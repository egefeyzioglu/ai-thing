// oxlint-disable effecttsgo/node-builtin-import -- Exercise native process cancellation with a temporary executable and filesystem notifications.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { blenderPreview } from "./BlenderPreview.ts";

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("blenderPreview", () => {
  const test = it.extend<{ source: Parameters<typeof blenderPreview>[0] }>({
    source: async ({ signal }, use) => {
      const workspaceRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "preview-test-"));
      const path = NodePath.join(workspaceRoot, "sample file.blend");
      try {
        await NodeFSP.writeFile(path, "first");
        await NodeFSP.writeFile(
          NodePath.join(workspaceRoot, "blender"),
          `#!/usr/bin/env node
const fs = require("node:fs");
const [source,output] = process.argv.slice(-2);
const data = fs.readFileSync(source,"utf8");
fs.writeFileSync(output,data);
fs.appendFileSync(source+".calls", "x");
if (data === "wait") setInterval(()=>{},1000);
if (data === "change") fs.writeFileSync(source,"updated");
if (data === "fail") process.exit(1);
`,
          { mode: 0o700 },
        );
        vi.stubEnv("PATH", workspaceRoot + NodePath.delimiter + process.env.PATH);
        await use({ workspaceRoot, path, mode: "glb", signal });
      } finally {
        vi.unstubAllEnvs();
        await NodeFSP.rm(workspaceRoot, { recursive: true, force: true });
      }
    },
  });

  test("shares a conversion and separates modes and source revisions", async ({ source }) => {
    const [a, b] = await Promise.all([blenderPreview(source), blenderPreview(source)]);
    expect(a).toBe(b);
    expect(a).toMatch(/\.glb$/);
    expect(await NodeFSP.readFile(source.path + ".calls", "utf8")).toBe("x");
    expect(await blenderPreview({ ...source, mode: "render" })).toMatch(/\.png$/);
    await NodeFSP.writeFile(source.path, "second");
    const updated = await blenderPreview(source);
    expect(updated).not.toBe(a);
    expect(await NodeFSP.readFile(updated, "utf8")).toBe("second");
  });

  test("discards failed and stale conversions", async ({ source }) => {
    await NodeFSP.writeFile(source.path, "fail");
    await expect(blenderPreview(source)).rejects.toThrow("conversion failed");
    await NodeFSP.writeFile(source.path, "change");
    await expect(blenderPreview(source)).rejects.toThrow("stale");
    expect(await NodeFSP.readFile(await blenderPreview(source), "utf8")).toBe("updated");
  });

  test("cancels queued and running conversions and releases the slot", async ({ source }) => {
    await NodeFSP.writeFile(source.path, "wait");
    const controller = new AbortController();
    const events = NodeFSP.watch(source.workspaceRoot);
    const ready = events.next();
    const running = blenderPreview({ ...source, signal: controller.signal });
    await ready;
    await events.return?.();
    const queued = new AbortController();
    const waiting = blenderPreview({ ...source, signal: queued.signal });
    queued.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    await NodeFSP.writeFile(source.path, "done");
    expect(await NodeFSP.readFile(await blenderPreview(source), "utf8")).toBe("done");
  });
});

it("preserves only supported Blender selection roles in the GLB hierarchy", async ({
  signal,
  skip,
}) => {
  const workspaceRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "preview-roles-"));
  const path = NodePath.join(workspaceRoot, "scene.blend");
  try {
    try {
      await NodeUtil.promisify(NodeChildProcess.execFile)(
        "blender",
        [
          "--background",
          "--factory-startup",
          "--disable-autoexec",
          "--python-exit-code",
          "1",
          "--python-expr",
          `
import bpy,sys
actor = bpy.data.objects.new('Actor', None)
head = bpy.data.objects.new('Head', None)
for obj in (actor, head):
    bpy.context.scene.collection.objects.link(obj)
head.parent = actor
cube = bpy.data.objects['Cube']
cube.parent = head
actor['ai_thing_role'] = 'object'
head['ai_thing_role'] = 'part'
head['private_note'] = 'not_for_export'
cube['ai_thing_role'] = 'invalid_role'
bpy.ops.wm.save_as_mainfile(filepath=sys.argv[-1])
`,
          "--",
          path,
        ],
        { signal },
      );
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return skip("Blender unavailable");
      throw error;
    }
    const data = await NodeFSP.readFile(
      await blenderPreview({ path, workspaceRoot, mode: "glb", signal }),
    );
    expect(data.readUInt32LE(8)).toBe(data.length);
    const json = data.toString("utf8", 20, 20 + data.readUInt32LE(12));
    const { nodes } = JSON.parse(json) as {
      nodes: { name: string; children?: number[]; extras?: unknown }[];
    };
    const actor = nodes.find((node) => node.name === "Actor")!;
    const head = nodes[actor.children![0]!]!;
    expect(actor.extras).toEqual({ ai_thing_role: "object" });
    expect(head.name).toBe("Head");
    expect(head.extras).toEqual({ ai_thing_role: "part" });
    expect(json).not.toContain("invalid_role");
    expect(json).not.toContain("not_for_export");
  } finally {
    await NodeFSP.rm(workspaceRoot, { recursive: true, force: true });
  }
});
