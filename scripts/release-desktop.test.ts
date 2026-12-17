// oxlint-disable effecttsgo/node-builtin-import -- Exercise the local release CLI against temporary artifacts.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { releaseAssets, stableVersion } from "./release-desktop.ts";

it("only accepts stable desktop versions", () => {
  expect(stableVersion("0.1.17")).toBe("0.1.17");
  for (const value of [undefined, "v0.1.17", "0.1.017", "1.0", "1.0.0-nightly.1", "../1.2.3"]) {
    expect(() => stableVersion(value)).toThrow("stable version");
  }
});

it("publishes only verified artifacts for the requested version", async ({ onTestFinished }) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "desktop-release-"));
  onTestFinished(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  const version = "0.1.17";
  const base = "AI-Thing-0.1.17-arm64";
  const zip = NodePath.join(dir, base + ".zip");
  const dmg = NodePath.join(dir, base + ".dmg");
  const manifest = NodePath.join(dir, "latest-mac.yml");
  const entries = ["zip", "dmg"].map((ext) => {
    NodeFS.writeFileSync(NodePath.join(dir, base + "." + ext), ext);
    return `  - url: ${base}.${ext}
    sha512: ${NodeCrypto.createHash("sha512").update(ext).digest("base64")}
    size: 3`;
  });
  const yaml = `version: ${version}
files:
${entries.join("\n")}
releaseDate: '2026-12-17T00:00:00.000Z'`;
  NodeFS.writeFileSync(manifest, yaml);
  NodeFS.writeFileSync(zip + ".blockmap", "map");
  NodeFS.writeFileSync(NodePath.join(dir, "builder-debug.yml"), "private");
  expect((await releaseAssets(dir, version)).assets).toEqual([
    manifest,
    zip,
    dmg,
    zip + ".blockmap",
  ]);
  await expect(releaseAssets(dir, "0.1.18")).rejects.toThrow("arm64");
  NodeFS.writeFileSync(manifest, yaml.replace("arm64", "x64"));
  await expect(releaseAssets(dir, version)).rejects.toThrow("arm64");
  NodeFS.writeFileSync(manifest, yaml);
  NodeFS.writeFileSync(zip, "bad");
  await expect(releaseAssets(dir, version)).rejects.toThrow("SHA-512");
});
