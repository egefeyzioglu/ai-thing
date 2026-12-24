#!/usr/bin/env node
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect Digest requires the whole ZIP in memory. Node supports incremental SHA-512.
import * as NodeCrypto from "node:crypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { DESKTOP_RELEASE_REPOSITORY as repository } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { parseUpdateManifest } from "./lib/update-manifest.ts";

class ReleaseError extends Schema.TaggedError<ReleaseError>()("ReleaseError", {
  message: Schema.String,
}) {}

class ManifestParseError extends Schema.TaggedError<ManifestParseError>()("ManifestParseError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not parse the macOS update manifest at ${this.path}.`;
  }
}

const execute = Effect.fn("desktopRelease.execute")(function* (
  command: string,
  args: string[],
  capture = false,
  env: Record<string, string> = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      env,
      extendEnv: true,
      stdout: capture ? "pipe" : "inherit",
      stderr: "inherit",
    }),
  );
  const stdout = capture ? yield* Stream.mkString(Stream.decodeText(handle.stdout)) : "";
  const code = yield* handle.exitCode;
  if (code !== 0)
    return yield* new ReleaseError({ message: `${command} failed with exit code ${code}` });
  return stdout.trim();
}, Effect.scoped);

const output = (command: string, ...args: string[]) => execute(command, args, true);
const run = (command: string, ...args: string[]) => execute(command, args);

export const releaseAssets = Effect.fn("desktopRelease.releaseAssets")(function* (
  directory: string,
  version: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifest = path.join(directory, "latest-mac.yml");
  const raw = yield* fs.readFileString(manifest);
  const update = yield* Effect.try({
    try: () => parseUpdateManifest(raw, manifest, "macOS"),
    catch: (cause) => new ManifestParseError({ path: manifest, cause }),
  });
  const base = `AI-Thing-${version}-arm64`;
  const zip = path.join(directory, base + ".zip");
  const dmg = path.join(directory, base + ".dmg");
  if (
    update.version !== version ||
    update.files.length !== 2 ||
    !["zip", "dmg"].every((ext) => update.files.some((file) => file.url === base + "." + ext))
  ) {
    return yield* new ReleaseError({
      message: "Expected the requested arm64 ZIP and DMG in latest-mac.yml",
    });
  }
  for (const file of update.files) {
    const artifact = path.join(directory, file.url);
    const hash = NodeCrypto.createHash("sha512");
    yield* Stream.runForEach(fs.stream(artifact), (chunk) => Effect.sync(() => hash.update(chunk)));
    if (
      !file.size ||
      Number((yield* fs.stat(artifact)).size) !== file.size ||
      hash.digest("base64") !== file.sha512
    ) {
      return yield* new ReleaseError({ message: `Size or SHA-512 mismatch for ${file.url}` });
    }
  }
  const maps = yield* Effect.filter([zip + ".blockmap", dmg + ".blockmap"], (file) =>
    fs.exists(file),
  );
  return { zip, assets: [manifest, zip, dmg, ...maps] };
});

const checkSource = Effect.fn("desktopRelease.checkSource")(function* (commit: string) {
  if (
    (yield* output("git", "status", "--porcelain")) ||
    (yield* output("git", "rev-parse", "HEAD")) !== commit
  ) {
    return yield* new ReleaseError({
      message: "Publishing requires a clean checkout at the commit being built.",
    });
  }
  if ((yield* output("gh", "api", `repos/${repository}/commits/main`, "--jq", ".sha")) !== commit) {
    return yield* new ReleaseError({
      message: `Publish from the current main commit on ${repository}.`,
    });
  }
});

const verifyApp = Effect.fn("desktopRelease.verifyApp")(function* (zip: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "verify-" });
  yield* run("ditto", "-x", "-k", zip, temp);
  const app = path.join(temp, "AI Thing.app");
  yield* run("codesign", "--verify", "--deep", "--strict", app);
  yield* run("xcrun", "stapler", "validate", app);
  yield* run("spctl", "--assess", "--type", "execute", "--verbose", app);
  const feed = yield* fs.readFileString(path.join(app, "Contents/Resources/app-update.yml"));
  const [owner, repo] = repository.split("/");
  for (const line of ["provider: github", `owner: ${owner}`, `repo: ${repo}`]) {
    if (!feed.split(/\r?\n/).includes(line))
      return yield* new ReleaseError({ message: `Unexpected update feed, missing ${line}` });
  }
}, Effect.scoped);

const checkRelease = Effect.fn("desktopRelease.checkRelease")(function* (
  version: string,
  tag: string,
) {
  // An interrupted upload can leave a draft without a Git ref.
  const releases = yield* output(
    "gh",
    "api",
    `repos/${repository}/releases`,
    "--paginate",
    "--jq",
    `.[] | select(.tag_name == "${tag}" or (.draft == false and .prerelease == false)) | .tag_name`,
  );
  for (const previous of releases.split("\n").filter(Boolean)) {
    if (previous === tag)
      return yield* new ReleaseError({
        message: `Release or draft ${tag} already exists. Inspect it before retrying.`,
      });
    if (compareSemverVersions(version, previous) <= 0)
      return yield* new ReleaseError({ message: `Already released ${previous}` });
  }
  const tags = yield* output(
    "gh",
    "api",
    `repos/${repository}/git/matching-refs/tags/${tag}`,
    "--jq",
    ".[].ref",
  );
  if (tags.split("\n").includes("refs/tags/" + tag))
    return yield* new ReleaseError({ message: `Tag ${tag} already exists` });
});

const command = Command.make(
  "release-desktop",
  {
    version: Argument.String("version"),
    publish: Flag.Boolean("publish").pipe(Flag.withDefault(false)),
  },
  Effect.fn("desktopRelease.main")(function* ({ version, publish }) {
    if (
      !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
      !version.split(".").every((part) => Number.isSafeInteger(Number(part)))
    ) {
      return yield* new ReleaseError({ message: "Expected a stable version, e.g. 0.1.17" });
    }
    if (
      (yield* HostProcess.Platform) !== "darwin" ||
      (yield* HostProcess.Architecture) !== "arm64"
    ) {
      return yield* new ReleaseError({ message: "Run this release on an Apple Silicon Mac." });
    }
    const commit = yield* output("git", "rev-parse", "HEAD");
    const tag = "v" + version;
    if (publish) {
      yield* checkSource(commit);
      yield* checkRelease(version, tag);
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory("release", { recursive: true });
    const directory = yield* fs.makeTempDirectory({
      directory: path.resolve("release"),
      prefix: tag + "-",
    });
    yield* execute(
      "node",
      [
        "scripts/build-desktop-artifact.ts",
        "--platform",
        "mac",
        "--target",
        "dmg",
        "--arch",
        "arm64",
        "--signed",
        "--build-version",
        version,
        "--output-dir",
        directory,
      ],
      false,
      {
        T3CODE_DESKTOP_UPDATE_REPOSITORY: repository,
        T3CODE_DESKTOP_SKIP_BUILD: "false",
        T3CODE_DESKTOP_MOCK_UPDATES: "false",
      },
    );
    const { zip, assets } = yield* releaseAssets(directory, version);
    yield* verifyApp(zip);
    yield* Console.log(`Verified ${tag} in ${directory}`);
    if (!publish) return;
    yield* checkSource(commit);
    yield* checkRelease(version, tag);
    // With assets, gh creates a draft, uploads, then publishes that same release by ID.
    yield* run(
      "gh",
      "release",
      "create",
      tag,
      "--repo",
      repository,
      "--target",
      commit,
      "--title",
      `AI Thing ${version}`,
      "--generate-notes",
      "--latest",
      ...assets,
    );
  }),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
