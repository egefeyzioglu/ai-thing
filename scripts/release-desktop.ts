// oxlint-disable effecttsgo/node-builtin-import -- Local release CLI streams large artifacts and runs macOS signing tools.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { DESKTOP_RELEASE_REPOSITORY as repository } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { parseUpdateManifest } from "./lib/update-manifest.ts";

export function stableVersion(input: string | undefined) {
  if (
    !input ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(input) ||
    !input.split(".").every((part) => Number.isSafeInteger(Number(part)))
  ) {
    throw new Error("Expected a stable version, e.g. 0.1.17");
  }
  return input;
}

export async function releaseAssets(directory: string, version: string) {
  const manifest = NodePath.join(directory, "latest-mac.yml");
  const update = parseUpdateManifest(NodeFS.readFileSync(manifest, "utf8"), manifest, "macOS");
  const base = `AI-Thing-${version}-arm64`;
  const zip = NodePath.join(directory, base + ".zip");
  const dmg = NodePath.join(directory, base + ".dmg");
  if (
    update.version !== version ||
    update.files.length !== 2 ||
    !["zip", "dmg"].every((ext) => update.files.some((file) => file.url === base + "." + ext))
  ) {
    throw new Error("Expected the requested arm64 ZIP and DMG in latest-mac.yml");
  }
  for (const file of update.files) {
    const path = NodePath.join(directory, file.url);
    const hash = NodeCrypto.createHash("sha512");
    for await (const chunk of NodeFS.createReadStream(path)) hash.update(chunk);
    if (
      !file.size ||
      NodeFS.statSync(path).size !== file.size ||
      hash.digest("base64") !== file.sha512
    ) {
      throw new Error(`Size or SHA-512 mismatch for ${file.url}`);
    }
  }
  const maps = [zip, dmg]
    .map((file) => file + ".blockmap")
    .filter((file) => NodeFS.existsSync(file));
  return { zip, assets: [manifest, zip, dmg, ...maps] };
}

function run(command: string, ...args: string[]) {
  NodeChildProcess.execFileSync(command, args, { stdio: "inherit" });
}

function output(command: string, ...args: string[]) {
  return NodeChildProcess.execFileSync(command, args, { encoding: "utf8" }).trim();
}

function checkSource(commit: string) {
  if (output("git", "status", "--porcelain") || output("git", "rev-parse", "HEAD") !== commit) {
    throw new Error("Publishing requires a clean checkout at the commit being built.");
  }
  if (output("gh", "api", `repos/${repository}/commits/main`, "--jq", ".sha") !== commit) {
    throw new Error(`Publish from the current main commit on ${repository}.`);
  }
}

function verifyApp(zip: string) {
  const temp = NodeFS.mkdtempSync(NodePath.join(NodePath.resolve("release"), "verify-"));
  try {
    run("ditto", "-x", "-k", zip, temp);
    const app = NodePath.join(temp, "AI Thing.app");
    run("codesign", "--verify", "--deep", "--strict", app);
    run("xcrun", "stapler", "validate", app);
    run("spctl", "--assess", "--type", "execute", "--verbose", app);
    const feed = NodeFS.readFileSync(
      NodePath.join(app, "Contents/Resources/app-update.yml"),
      "utf8",
    );
    const [owner, repo] = repository.split("/");
    for (const line of ["provider: github", `owner: ${owner}`, `repo: ${repo}`]) {
      if (!feed.split(/\r?\n/).includes(line))
        throw new Error(`Unexpected update feed, missing ${line}`);
    }
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
}

async function main() {
  const { values, positionals } = NodeUtil.parseArgs({
    options: { publish: { type: "boolean" } },
    allowPositionals: true,
  });
  const version = stableVersion(positionals.length === 1 ? positionals[0] : undefined);
  if (
    HostProcess.Platform.defaultValue() !== "darwin" ||
    HostProcess.Architecture.defaultValue() !== "arm64"
  ) {
    throw new Error("Run this release on an Apple Silicon Mac.");
  }
  const commit = output("git", "rev-parse", "HEAD");
  const tag = "v" + version;
  if (values.publish) {
    checkSource(commit);
    const latest = output(
      "gh",
      "release",
      "list",
      "--repo",
      repository,
      "--exclude-drafts",
      "--exclude-pre-releases",
      "--json",
      "tagName",
      "--jq",
      ".[].tagName",
    );
    for (const previous of latest.split("\n").filter(Boolean)) {
      if (compareSemverVersions(version, previous) <= 0)
        throw new Error(`Already released ${previous}`);
    }
    const tags = output(
      "gh",
      "api",
      `repos/${repository}/git/matching-refs/tags/${tag}`,
      "--jq",
      ".[].ref",
    );
    if (tags.split("\n").includes("refs/tags/" + tag)) throw new Error(`Tag ${tag} already exists`);
  }
  NodeFS.mkdirSync("release", { recursive: true });
  const directory = NodeFS.mkdtempSync(NodePath.resolve("release", tag + "-"));
  NodeChildProcess.execFileSync(
    process.execPath,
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
    {
      stdio: "inherit",
      env: {
        ...process.env,
        T3CODE_DESKTOP_UPDATE_REPOSITORY: repository,
        T3CODE_DESKTOP_SKIP_BUILD: "false",
        T3CODE_DESKTOP_MOCK_UPDATES: "false",
      },
    },
  );
  const { zip, assets } = await releaseAssets(directory, version);
  verifyApp(zip);
  console.log(`Verified ${tag} in ${directory}`);
  if (!values.publish) return;
  checkSource(commit);
  // Keep the feed unchanged until all assets have uploaded successfully.
  run(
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
    "--draft",
    ...assets,
  );
  run("gh", "release", "edit", tag, "--repo", repository, "--draft=false", "--latest");
}

if (import.meta.main) await main();
