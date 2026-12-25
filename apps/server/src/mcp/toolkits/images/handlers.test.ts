// oxlint-disable effecttsgo/node-builtin-import -- The image store and its fixtures use synchronous Node file operations.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import sharp from "sharp";
import { vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import { ImageStore } from "../../../images/ImageStore.ts";

import { makeImageStoreLayer, THREAD_ID } from "../../../testUtils/imageStore.ts";
import * as VersionStore from "../../../images/VersionStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { type ImagesToolHandlers, make as makeHandlers } from "./handlers.ts";

const isJson = Schema.is(Schema.Json);
const OUTPUT_FOLDER = "threads/2026-09-30-poster-drafts-spring-launch";

const invocation = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  client: undefined,
  requestNamespace: "images-test",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

let root: string;
beforeEach(() => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "aithing-image-tools-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  NodeFS.rmSync(root, { recursive: true, force: true });
});

const png = (width: number, height: number) =>
  Effect.promise(() =>
    sharp({ create: { width, height, channels: 3, background: "#3366cc" } })
      .png()
      .toBuffer(),
  );

const call = <K extends keyof ImagesToolHandlers>(
  tool: K,
  input: Parameters<ImagesToolHandlers[K]>[0],
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["images"],
) =>
  Effect.flatMap(makeHandlers, (handlers) =>
    (handlers[tool] as (input: unknown) => ReturnType<ImagesToolHandlers[K]>)(input),
  ).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, invocation(capabilities)),
    Effect.provide(makeImageStoreLayer(root)),
  );

describe("image tool handlers", () => {
  it.live("resumes an unfinished paid variant after the first sibling takes its filename", () =>
    Effect.gen(function* () {
      const source = yield* png(32, 32);
      NodeFS.writeFileSync(NodePath.join(root, "hero.png"), source);
      const store = yield* ImageStore;
      let submissions = 0;
      let retrying = false;
      vi.stubGlobal("fetch", (url: string | URL, init: RequestInit) => {
        const path = new URL(url).pathname;
        if (path === "/api/v1/auth/device")
          return Response.json({ token: "device", code: "ABCD1234EFGH" });
        if (path === "/api/v1/account")
          return Response.json({
            accountId: "owner",
            remaining: retrying ? 0 : 10,
            limit: 10,
            reset: "2027-01-01",
            prices: { "gemini-2.5-flash-image/1K/1:1/1": 5 },
          });
        if (path === "/api/v1/generations") {
          submissions++;
          return Response.json({ id: "accepted" });
        }
        if (init.method === "DELETE") return Response.json({});
        if (path === "/image") return new Response(new Uint8Array(source));
        if (submissions === 2 && !retrying) return new Response(null, { status: 503 });
        return Response.json({ status: "completed", url: "https://test.ufs.sh/image" });
      });
      yield* store.account({ action: "start" });
      yield* store.account({ action: "confirm" });
      // Force the first variant to commit before interrupting delivery of the second.
      const committed = yield* Deferred.make<void>();
      const handlers = yield* makeHandlers.pipe(
        Effect.provideService(ImageStore, {
          ...store,
          generate: (request) =>
            request.newPath === "hero-alt1.png"
              ? store
                  .generate(request)
                  .pipe(Effect.ensuring(Deferred.succeed(committed, undefined)))
              : Deferred.await(committed).pipe(Effect.andThen(store.generate(request))),
        }),
      );
      const edit = { path: "hero.png", prompt: "a bird", variants: 2, invocation_id: "batch" };
      const partial = yield* handlers.edit_image(edit);
      expect(partial.images).toHaveLength(1);
      expect(partial.text).toContain("Failed hero-alt2.png");
      retrying = true;
      const recovered = yield* handlers.edit_image(edit);
      expect(recovered.images).toHaveLength(2);
      expect(recovered.text).toContain("hero-alt1.png");
      expect(recovered.text).toContain("hero-alt2.png");
      expect(NodeFS.existsSync(NodePath.join(root, "hero-alt3.png"))).toBe(false);
      expect(submissions).toBe(2);
    }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation(["images"])),
      Effect.provide(makeImageStoreLayer(root)),
    ),
  );

  it.live("lists models with availability, cost, and where this thread's images go", () =>
    Effect.gen(function* () {
      const result = yield* call("list_image_models", {});
      expect(result.text).toContain("gemini-2.5-flash-image (default)");
      expect(result.text).toMatch(/provider: gemini/);
      expect(result.text).toMatch(/available|unavailable \(GEMINI_API_KEY not set\)/);
      expect(result.text).toContain("$0.039");
      expect(result.text).toContain(`saved under ${OUTPUT_FOLDER}/`);
      expect(result.text).toContain("path@N");
      expect(result.text).toContain("aithing.env");
      expect(result.images).toHaveLength(0);
      expect(result.structured).toMatchObject({ outputFolder: OUTPUT_FOLDER });
    }),
  );

  it.live("refuses without the images capability", () =>
    Effect.gen(function* () {
      const error = yield* call("list_image_models", {}, ["preview"]).pipe(Effect.flip);
      expect(error._tag).toBe("McpCapabilityUnavailableError");
    }),
  );

  it.live("views a project image, a specific version, and a bare name from the thread folder", () =>
    Effect.gen(function* () {
      NodeFS.writeFileSync(NodePath.join(root, "hero.png"), yield* png(40, 20));
      const current = yield* call("view_image", { path: "hero.png", max_side: 16 });
      expect(current.images).toHaveLength(1);
      expect(current.images[0]!.mimeType).toBe("image/jpeg");
      expect(current.text).toBe(`${NodePath.join(root, "hero.png")} (40x20)`);

      // commitVersion adopts the untracked 40x20 file as v1 before appending.
      VersionStore.commitVersion(root, "hero.png", yield* png(10, 10), { kind: "upload" });
      VersionStore.commitVersion(root, "hero.png", yield* png(30, 30), { kind: "upload" });
      const old = yield* call("view_image", { path: "hero.png@2" });
      expect(old.text).toBe(
        `${VersionStore.versionFile(root, "hero.png", 2)} (10x10) · version 2 of 3`,
      );
      expect(old.structured).toMatchObject({ version: 2, versions: 3, width: 10, height: 10 });
      const latest = yield* call("view_image", { path: "hero.png" });
      expect(latest.text).toContain("version 3 of 3 (current)");

      NodeFS.mkdirSync(NodePath.join(root, OUTPUT_FOLDER), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, OUTPUT_FOLDER, "draft.png"), yield* png(8, 8));
      const inFolder = yield* call("view_image", { path: "draft.png" });
      expect(inFolder.structured).toMatchObject({
        path: NodePath.join(root, OUTPUT_FOLDER, "draft.png"),
      });

      const missing = yield* call("view_image", { path: "nope.png" }).pipe(Effect.flip);
      expect(missing.message).toMatch(/Image not found/);
    }),
  );

  it.live("reports history with derivations and alternatives", () =>
    Effect.gen(function* () {
      VersionStore.commitVersion(root, "hero.png", yield* png(10, 10), { kind: "upload" });
      VersionStore.commitVersion(
        root,
        "hero.png",
        yield* png(12, 12),
        { kind: "edit", prompt: "make it bluer than the sky" },
        { parents: ["hero.png@1"] },
      );
      VersionStore.commitVersion(
        root,
        "hero-alt1.png",
        yield* png(12, 12),
        { kind: "edit" },
        { parents: ["hero.png@1"] },
      );
      const history = yield* call("image_history", { path: "hero.png" });
      expect(history.text).toContain("hero.png · 2 versions, current v2");
      expect(history.text).toContain("* v2");
      expect(history.text).toContain("make it bluer");
      expect(history.text).toContain("Derived from: hero.png@1");
      expect(history.text).toContain("hero-alt1.png@1 (alternative)");
      expect(history.images).toHaveLength(1);
      expect(history.structured).toMatchObject({ current: 2, derivedFrom: ["hero.png@1"] });
    }),
  );

  it.live("restores an older version as a new one", () =>
    Effect.gen(function* () {
      VersionStore.commitVersion(root, "hero.png", yield* png(10, 10), { kind: "upload" });
      VersionStore.commitVersion(root, "hero.png", yield* png(20, 20), { kind: "upload" });
      const restored = yield* call("restore_image_version", { path: "hero.png", version: 1 });
      expect(restored.text).toMatch(/^Restored hero.png@1 as version 3\. Saved /);
      expect(restored.structured).toMatchObject({ version: 3, ref: "hero.png@3" });
      // An uploaded version has no model, credits or cost; MCP rejects them as `undefined`.
      expect(isJson(restored.structured)).toBe(true);
      expect(VersionStore.readManifest(root, "hero.png")?.versions[2]).toMatchObject({
        threadId: THREAD_ID,
        parents: ["hero.png@1"],
      });
    }),
  );

  // An unknown model fails before any provider is called, so this never spends a key.
  it.live("fails generation with a readable message for an unknown model", () =>
    Effect.gen(function* () {
      const error = yield* call("generate_image", {
        prompt: "a red square",
        model: "no-such-model",
      }).pipe(Effect.flip);
      expect(error.message).toMatch(/Unknown model "no-such-model"/);
    }),
  );
});
