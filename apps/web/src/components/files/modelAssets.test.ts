import { expect, it } from "vite-plus/test";
import { gltfResources, modelAssetPath } from "./modelAssets";

it("resolves sibling names without passing URL syntax or traversal to the host", () => {
  expect(modelAssetPath("./textures\\red%20brick.png")).toBe("textures/red brick.png");
  for (const path of [
    "https://host/a",
    "//host/a",
    "\\\\host\\a",
    "./%2fhost",
    "%2e%2e/a",
    "a/%252e%252e/b",
    "file:///a",
    "blob:x",
    "a?b",
    "a#b",
    "C:\\a",
  ])
    expect(() => modelAssetPath(path)).toThrow();
});

it("finds unique glTF dependencies in both JSON and binary files, skipping embedded data", () => {
  const json = new TextEncoder().encode(
    JSON.stringify({
      buffers: [{ uri: "mesh.bin" }, {}],
      images: [{ uri: "a.png" }, { uri: "data:image/png;base64,AA==" }, { uri: "a.png" }],
    }),
  );
  const glb = new DataView(new ArrayBuffer(20 + json.length));
  glb.setUint32(0, 0x46546c67, true);
  glb.setUint32(12, json.length, true);
  new Uint8Array(glb.buffer, 20).set(json);
  for (const bytes of [json.buffer, glb.buffer])
    expect([...gltfResources(bytes)]).toEqual(["mesh.bin", "a.png"]);
});
