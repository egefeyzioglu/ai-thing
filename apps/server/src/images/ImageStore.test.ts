// oxlint-disable effecttsgo/node-builtin-import -- The image store and its fixtures use synchronous Node file operations.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import { makeImageStoreLayer, THREAD_ID } from "../testUtils/imageStore.ts";
import * as Secrets from "../auth/ServerSecretStore.ts";
import * as ImageStore from "./ImageStore.ts";

let root: string;
beforeEach(() => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "aithing-image-store-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  NodeFS.rmSync(root, { recursive: true, force: true });
});

const withStore = <A, E, R>(
  body: (store: ImageStore.ImageStore["Service"]) => Effect.Effect<A, E, R>,
) => Effect.flatMap(ImageStore.ImageStore, body).pipe(Effect.provide(makeImageStoreLayer(root)));

describe("ImageStore", () => {
  it.live(
    "recovers an ambiguous hosted submission after reconnect and replays the saved result",
    () =>
      withStore((store) =>
        Effect.gen(function* () {
          vi.stubEnv("GEMINI_API_KEY", "personal-secret");
          let token = "private-device-secret";
          let accountId = "owner";
          const submissions: string[] = [];
          const calls: string[] = [];
          let remaining = 0;
          const submitted = Promise.withResolvers<void>();
          const resume = Promise.withResolvers<void>();
          vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
            const path = new URL(url).pathname;
            calls.push(path);
            if (path === "/api/v1/auth/device")
              return Response.json({ token, code: "ABCD1234EFGH" });
            if (path === "/f/result") {
              expect(new Headers(init.headers).has("authorization")).toBe(false);
              return new Response(
                Buffer.from(
                  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
                  "base64",
                ),
              );
            }
            expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + token);
            if (path === "/api/v1/account")
              return Response.json({
                accountId,
                remaining,
                limit: 1000,
                reset: "2027-01-01",
                prices: { "gemini-2.5-flash-image/1K/1:1/0": 5 },
              });
            if (path === "/api/v1/generations") {
              expect(String(init.body)).not.toContain("secret");
              submissions.push(String(init.body));
              submitted.resolve();
              await resume.promise;
              if (submissions.length === 1) throw new Error("reply lost");
              if (submissions.length === 2) return new Response(null, { status: 409 });
              return Response.json({ id: "accepted" });
            }
            if (path.startsWith("/api/v1/generations/") && remaining === 1000)
              return new Response(null, { status: 503 });
            if (path.startsWith("/api/v1/generations/"))
              return Response.json({ status: "completed", url: "https://test.ufs.sh/f/result" });
            return Response.json({});
          });
          const device = yield* store.account({ action: "start" });
          expect(device.code).toBe("ABCD-1234-EFGH");
          expect(JSON.stringify(device)).not.toContain(token);
          yield* store.account({ action: "confirm" });
          const account = yield* store.listModels();
          expect(account.billing).toBe("hosted");
          expect(JSON.stringify(account)).not.toContain(token);
          const input = {
            cwd: root,
            prompt: "bird",
            viaRpc: true,
            billing: "hosted" as const,
            quotedCredits: 5,
            invocationId: "attempt",
          };
          expect(
            (yield* Effect.flip(store.generate({ cwd: root, prompt: "bird", viaRpc: true })))
              .message,
          ).toContain("credit quote");
          expect((yield* Effect.flip(store.generate(input))).message).toContain("Insufficient");
          remaining = 1000;
          yield* Effect.flip(store.generate({ ...input, quotedCredits: 1 }));
          const first = yield* store.generate(input).pipe(Effect.flip, Effect.forkChild);
          yield* Effect.promise(() => submitted.promise);
          const duplicate = yield* Effect.flip(store.generate({ ...input, invocationId: "other" }));
          expect(duplicate.message).toContain("already in progress");
          resume.resolve();
          yield* Fiber.join(first);
          expect(submissions).toHaveLength(2);
          expect(submissions[1]).toBe(submissions[0]);
          remaining = 0;
          yield* store.account({ action: "disconnect" });
          token = "new-device-token";
          yield* store.account({ action: "start" });
          yield* store.account({ action: "confirm" });
          accountId = "different-account";
          expect((yield* Effect.flip(store.generate(input))).message).toContain("Insufficient");
          accountId = "owner";
          const result = yield* store.generate(input);
          expect(result.version.source.credits).toBe(5);
          expect(yield* store.generate(input)).toEqual(result);
          expect(
            (yield* Effect.flip(store.generate({ ...input, invocationId: "intentional-rerun" })))
              .message,
          ).toContain("Insufficient");
          expect(NodeFS.existsSync(NodePath.join(root, result.path))).toBe(true);
          expect(submissions).toHaveLength(2);
          remaining = 50;
          const siblings = yield* Effect.forEach(
            ["first", "second"],
            (prompt) => store.generate({ cwd: root, prompt, newPath: "poster.png" }),
            { concurrency: 2 },
          );
          expect(siblings.map((s) => s.path).sort()).toEqual(["poster-2.png", "poster.png"]);
          yield* store.account({ action: "disconnect" });
          yield* Effect.flip(store.generate(input));
          yield* store.account({ action: "personal" });
          expect((yield* store.listModels()).billing).toBe("personal");
          expect(calls.filter((path) => path === "/api/v1/generations")).toHaveLength(4);
          expect(calls.every((path) => path.startsWith("/api/v1/") || path === "/f/result")).toBe(
            true,
          );
        }),
      ),
  );

  it.live("keeps personal billing available without sending credentials to a changed origin", () =>
    withStore((store) =>
      Effect.gen(function* () {
        const secrets = yield* Secrets.ServerSecretStore.pipe(Effect.provide(Secrets.layer));
        yield* secrets.set(
          "images-account",
          Buffer.from(
            JSON.stringify({ origin: "https://previous.example", token: "old", billing: "hosted" }),
          ),
        );
        const fetch = vi.fn();
        vi.stubGlobal("fetch", fetch);
        expect((yield* store.listModels()).originChanged).toBe(true);
        yield* store.account({ action: "personal" });
        expect((yield* store.listModels()).billing).toBe("personal");
        expect((yield* Effect.flip(store.account({ action: "start" }))).message).toContain(
          "previous",
        );
        expect(fetch).not.toHaveBeenCalled();
      }),
    ),
  );

  it.live("rotates credentials without echoing keys and restores the environment on removal", () =>
    withStore((store) =>
      Effect.gen(function* () {
        const key = "GEMINI_API_KEY";
        vi.stubEnv(key, "ambient-token");
        const sent: string[] = [];
        vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
          const token = new Headers(init.headers).get("x-goog-api-key") ?? "";
          sent.push(token);
          return Promise.resolve(new Response("Invalid key " + token, { status: 401 }));
        });
        const checkGeneration = Effect.gen(function* () {
          const failure = yield* Effect.flip(store.generate({ cwd: root, prompt: "a kite" }));
          expect(failure.message).toContain("401");
          expect(failure.message).not.toContain("token");
        });
        for (const value of ["first-token", "second-token"]) {
          yield* store.setProviderKey({ key, value });
          const status = yield* store.listModels();
          expect(status.savedKeys).toEqual([key]);
          expect(status.models.filter((m) => m.key === key).every((m) => m.available)).toBe(true);
          expect(JSON.stringify(status)).not.toContain(value);
          yield* checkGeneration;
        }
        yield* Effect.flip(store.setProviderKey({ key, value: "   " }));
        yield* checkGeneration;
        yield* store.setProviderKey({ key, value: null });
        expect((yield* store.listModels()).savedKeys).toEqual([]);
        yield* checkGeneration;
        expect(sent).toEqual(["first-token", "second-token", "second-token", "ambient-token"]);
      }),
    ),
  );

  it.live("scopes saved keys to their provider and restores original availability", () =>
    withStore((store) =>
      Effect.gen(function* () {
        const before = yield* store.listModels();
        for (const key of ["OPENAI_API_KEY", "ARK_API_KEY"] as const) {
          yield* store.setProviderKey({ key, value: "provider-token" });
          const current = yield* store.listModels();
          expect(current.savedKeys).toEqual([key]);
          expect(current.models).toEqual(
            before.models.map((m) => (m.key === key ? { ...m, available: true } : m)),
          );
          yield* store.setProviderKey({ key, value: null });
          expect(yield* store.listModels()).toEqual(before);
        }
      }),
    ),
  );

  it.live("indexes adopted files and emits one coalesced index after a burst of changes", () =>
    Effect.gen(function* () {
      NodeFS.writeFileSync(NodePath.join(root, "a.png"), "one");
      NodeFS.writeFileSync(NodePath.join(root, "brief.md"), "# brief");

      const emitted = yield* withStore((store) =>
        Effect.gen(function* () {
          const first = yield* Deferred.make<void>();
          const collector = yield* store.subscribe(root).pipe(
            Stream.tap(() => Deferred.succeed(first, undefined)),
            // The publish debounce may group the writes into one or several
            // emissions; stop once the final state has arrived.
            Stream.takeUntil((index) => {
              const entry = index.entries.find((e) => e.path === "a.png");
              return entry?.starred === true && entry.versions === 2 && entry.rejected;
            }),
            Stream.runCollect,
            Effect.forkScoped,
          );
          yield* Deferred.await(first);
          yield* store.star(root, "a.png", true);
          yield* store.commit(root, "a.png", Buffer.from("two"), { kind: "upload" });
          yield* store.reject(root, "a.png", 2, true);
          return yield* Fiber.join(collector);
        }).pipe(Effect.scoped),
      );

      expect(emitted.length).toBeGreaterThanOrEqual(2);
      const initial = emitted[0]!;
      expect(initial.cwd).toBe(root);
      expect(initial.briefFiles).toEqual(["brief.md"]);
      // The initial index goes out before the background walk adopts files.
      const final = emitted[emitted.length - 1]!;
      expect(final.entries.map((e) => e.path).sort()).toEqual(["a.png", "brief.md"]);
      expect(final.entries.find((e) => e.path === "a.png")).toMatchObject({
        starred: true,
        versions: 2,
        rejected: true,
      });
    }),
  );

  it.live("adopts an untracked file on versions() and reports its manifest", () =>
    Effect.gen(function* () {
      NodeFS.writeFileSync(NodePath.join(root, "b.png"), "bytes");
      const manifest = yield* withStore((store) => store.versions(root, "b.png"));
      expect(manifest).toMatchObject({ path: "b.png", current: 1 });
      expect(manifest.versions[0]!.source.kind).toBe("adopt");
    }),
  );

  it.live("maps store failures to ImagesError", () =>
    Effect.gen(function* () {
      const error = yield* withStore((store) =>
        store.versions(root, "../outside.png").pipe(Effect.flip),
      );
      expect(error._tag).toBe("ImagesError");
      expect(error.message).toMatch(/Not a trackable project path/);
    }),
  );

  it.live("derives the thread output folder from the thread's date and title", () =>
    Effect.gen(function* () {
      const [folder, cwd] = yield* withStore((store) =>
        Effect.all([store.threadOutputFolder(THREAD_ID), store.threadCwd(THREAD_ID)]),
      );
      expect(folder).toBe("threads/2026-09-30-poster-drafts-spring-launch");
      expect(cwd).toBe(root);
      expect(ImageStore.slugify("")).toBe("");
    }),
  );

  it("reads provider keys from env files without overriding the process environment", () => {
    const file = NodePath.join(root, "aithing.env");
    NodeFS.writeFileSync(
      file,
      '# keys\nGEMINI_API_KEY="from-file"\nOPENAI_API_KEY=file-openai\nOTHER=ignored\n',
    );
    const env = ImageStore.loadProviderEnv([file, NodePath.join(root, "missing.env")], {
      GEMINI_API_KEY: "from-process",
    });
    expect(env.GEMINI_API_KEY).toBe("from-process");
    expect(env.OPENAI_API_KEY).toBe("file-openai");
    expect(env.OTHER).toBeUndefined();
  });
});
