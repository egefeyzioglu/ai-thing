// oxlint-disable effecttsgo/node-builtin-import -- This build script writes Sharp and ICO buffers.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import sharp from "sharp";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const check = NodeProcess.argv.includes("--check");
async function emit(path: string, data: Buffer) {
  if (check) {
    if (!(await NodeFSP.readFile(path)).equals(data)) throw new Error("Stale icon: " + path);
    return;
  }
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  await NodeFSP.writeFile(path, data);
}

const logo = await NodeFSP.readFile("assets/logo.svg", "utf8");
for (const [channel, color] of Object.entries({
  prod: "#17181c",
  dev: "#2449ac",
  nightly: "#52358a",
})) {
  const svg = Buffer.from(logo.replace("#17181c", color));
  const png = (size: number) => sharp(svg, { density: 576 }).resize(size).png().toBuffer();
  const ico = async (sizes: readonly number[]) =>
    encodePngIco(
      await Promise.all(sizes.map(async (size) => ({ size, contents: await png(size) }))),
    );
  const prefix = "assets/" + channel + "/ai-";
  await emit(prefix + "windows.ico", await ico(WINDOWS_ICON_SIZES));
  await emit(prefix + "universal-1024.png", await png(1024));
  await emit(
    prefix + "macos-1024.png",
    await sharp(await png(824))
      .extend({ top: 100, bottom: 100, left: 100, right: 100, background: "#00000000" })
      .png()
      .toBuffer(),
  );
  const web = [
    ["favicon.ico", "favicon.ico", await ico([16, 32, 48])],
    ["favicon-16x16.png", "favicon-16x16.png", await png(16)],
    ["favicon-32x32.png", "favicon-32x32.png", await png(32)],
    ["apple-touch-180.png", "apple-touch-icon.png", await png(180)],
    ["icon-192x192.png", "icon-192x192.png", await png(192)],
    ["icon-512x512.png", "icon-512x512.png", await png(512)],
  ] as const;
  for (const [name, target, data] of web) {
    await emit(prefix + "web-" + name, data);
    if (channel === "dev") await emit("apps/web/public/" + target, data);
    if (channel === "prod" && (target === "favicon.ico" || target === "apple-touch-icon.png"))
      await emit("apps/docs/public/" + target, data);
  }
  if (channel === "prod") await emit("apps/docs/public/logo.svg", svg);
}
