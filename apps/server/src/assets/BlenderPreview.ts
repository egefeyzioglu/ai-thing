// oxlint-disable effecttsgo/node-builtin-import -- The Blender process needs a private environment, forced termination and synchronous exit cleanup.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const maxBytes = 128 * 1024 * 1024;
const script = `
import bpy, sys, os
source, output = sys.argv[-2:]
if os.name == 'posix':
    import resource
    resource.setrlimit(resource.RLIMIT_FSIZE, (${maxBytes}, ${maxBytes}))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    if sys.platform == 'linux':
        resource.setrlimit(resource.RLIMIT_AS, (8 << 30, 8 << 30))

bpy.ops.wm.open_mainfile(filepath=source, load_ui=False, use_scripts=False)
scene = bpy.context.scene
for s in bpy.data.scenes:
    r = s.render
    r.use_compositing = False
    r.use_sequencer = False
    r.use_stamp = False
    r.use_multiview = False
    r.use_border = False
    r.filepath = output
    r.threads_mode = 'FIXED'
    r.threads = 2
    for layer in s.view_layers:
        layer.samples = 0
        layer.use_pass_combined = True

if output.endswith('.glb'):
    if "glTF2ExportSettings" in scene:
        del scene["glTF2ExportSettings"]
    # Applying modifiers preserves procedural geometry but would discard shape keys.
    apply_modifiers = not any(mesh.shape_keys for mesh in bpy.data.meshes)
    result = bpy.ops.export_scene.gltf(export_apply=apply_modifiers, filepath=output, export_format='GLB',
        export_cameras=True, export_lights=True, export_animations=True,
        export_extras=False, export_keep_originals=False)
    # Keep arbitrary Blender custom properties private. Add just the selection
    # roles to the GLB JSON chunk, copying the binary data without decoding it.
    roles = {o.name: o.get("ai_thing_role") for o in scene.objects
             if o.get("ai_thing_role") in ("object", "part")}
    if roles and 'FINISHED' in result:
        import json, struct, shutil
        with open(output, 'rb') as src, open(output + '.tmp', 'wb') as dst:
            magic, version, size, length, kind = struct.unpack('<4sIII4s', src.read(20))
            doc = json.loads(src.read(length))
            for node in doc.get('nodes', []):
                role = roles.get(node.get('name'))
                if role:
                    node.setdefault('extras', {})['ai_thing_role'] = role
            data = json.dumps(doc, separators=(',', ':')).encode()
            data += b' ' * (-len(data) % 4)
            dst.write(struct.pack('<4sIII4s', magic, version, size - length + len(data), len(data), kind))
            dst.write(data)
            shutil.copyfileobj(src, dst)
        os.replace(output + '.tmp', output)
else:
    if not scene.camera:
        raise RuntimeError('No scene camera')
    r = scene.render
    scale = min(1, 1024 / max(r.resolution_x, r.resolution_y))
    r.resolution_x = max(4, round(r.resolution_x * scale))
    r.resolution_y = max(4, round(r.resolution_y * scale))
    r.resolution_percentage = 100
    r.image_settings.file_format = 'PNG'
    r.image_settings.color_depth = '8'
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False
    if hasattr(scene, 'eevee') and hasattr(scene.eevee, 'taa_render_samples'):
        scene.eevee.taa_render_samples = 8
    result = bpy.ops.render.render(write_still=True)
if 'FINISHED' not in result:
    raise RuntimeError('Preview failed')
`;

type Input = {
  path: string;
  workspaceRoot: string;
  mode: "glb" | "render";
  signal: AbortSignal;
};

async function convert(input: Input, cwd: string, output: string) {
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(90_000)]);
  signal.throwIfAborted();
  const child = NodeChildProcess.spawn(
    "blender",
    [
      "--background",
      "--factory-startup",
      "--disable-autoexec",
      "--threads",
      "2",
      "--python-exit-code",
      "1",
      "--python-expr",
      script,
      "--",
      input.path,
      output,
    ],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: cwd,
        USERPROFILE: cwd,
        TMPDIR: cwd,
        TEMP: cwd,
        TMP: cwd,
        BLENDER_USER_CONFIG: cwd,
      },
      stdio: "ignore",
      windowsHide: true,
    },
  );
  const cancel = () => {
    child.kill("SIGKILL");
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    signal.throwIfAborted();
    if (code !== 0) throw new Error("Blender preview conversion failed");
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

let directory: string | undefined;
const cache = new Map<string, number>();
let busy = false;
const pending = new Set<() => void>();

async function acquire(signal: AbortSignal) {
  signal.throwIfAborted();
  if (!busy) {
    busy = true;
    return;
  }
  if (pending.size >= 16) throw new Error("Blender preview queue full");
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      pending.delete(start);
      signal.removeEventListener("abort", cancel);
      resolve();
    };
    const cancel = () => {
      pending.delete(start);
      reject(signal.reason);
    };
    pending.add(start);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

async function fingerprint(input: Input) {
  const file = await NodeFSP.stat(input.path, { bigint: true });
  if (!file.isFile() || file.size > 512n * 1024n * 1024n)
    throw new Error("Invalid Blender preview source");
  return NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        input.workspaceRoot,
        input.path,
        String(file.dev),
        String(file.ino),
        String(file.size),
        String(file.mtimeNs),
        String(file.ctimeNs),
      ]),
    )
    .digest("hex");
}

// Serialize cache checks with conversion so concurrent requests share the published file.
export async function blenderPreview(input: Input): Promise<string> {
  await acquire(input.signal);
  try {
    input.signal.throwIfAborted();
    const key = await fingerprint(input);
    if (!directory) {
      const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ai-thing-blender-"));
      directory = root;
      process.once("exit", () => NodeFS.rmSync(root, { recursive: true, force: true }));
    }
    const name = key + (input.mode === "glb" ? ".glb" : ".png");
    const target = NodePath.join(directory, name);
    const size = cache.get(target);
    if (size !== undefined) {
      cache.delete(target);
      if ((await NodeFSP.lstat(target).catch(() => undefined))?.size === size) {
        cache.set(target, size);
        return target;
      }
    }
    const cwd = await NodeFSP.mkdtemp(NodePath.join(directory, "job-"));
    try {
      const output = NodePath.join(cwd, name);
      await convert(input, cwd, output);
      const file = await NodeFSP.lstat(output);
      if (
        !file.isFile() ||
        file.size === 0 ||
        file.size > maxBytes ||
        key !== (await fingerprint(input))
      ) {
        throw new Error("Invalid or stale Blender preview");
      }
      input.signal.throwIfAborted();
      while (
        cache.size >= 32 ||
        Array.from(cache.values()).reduce((a, b) => a + b, 0) + file.size > 4 * maxBytes
      ) {
        const oldest = cache.keys().next().value;
        if (!oldest) break;
        await NodeFSP.rm(oldest, { force: true });
        cache.delete(oldest);
      }
      await NodeFSP.rename(output, target);
      cache.set(target, file.size);
      return target;
    } finally {
      await NodeFSP.rm(cwd, { recursive: true, force: true });
    }
  } finally {
    const next = pending.values().next().value;
    if (next) next();
    else busy = false;
  }
}
