import { afterEach, expect, it, vi } from "vite-plus/test";
import { Mesh } from "three";
import { disposeModel, loadModel } from "./modelLoader";

const dataUrl = (text: string) => "data:text/plain," + encodeURIComponent(text);
afterEach(() => {
  vi.unstubAllGlobals();
});

it("resolves the sibling buffer and builds a triangle", async () => {
  vi.stubGlobal("ProgressEvent", Event);
  const json = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          min: [0, 0, 0],
          max: [1, 1, 0],
        },
      ],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      buffers: [{ uri: "mesh%20data.bin", byteLength: 36 }],
    }),
  );
  const signal = new AbortController().signal;
  const resolveAsset = vi.fn(
    () =>
      "data:application/octet-stream;base64," +
      btoa(
        String.fromCharCode(
          ...new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer),
        ),
      ),
  );
  const root = await loadModel(
    { src: dataUrl(new TextDecoder().decode(json)), name: "model.gltf", resolveAsset },
    signal,
  );
  expect(resolveAsset).toHaveBeenCalledWith("mesh data.bin");
  const mesh = root.children[0];
  expect(mesh).toBeInstanceOf(Mesh);
  if (mesh instanceof Mesh) expect(mesh.geometry.getAttribute("position").count).toBe(3);
  disposeModel(root);
});

it("rejects an external texture before requesting any sibling resources", async () => {
  const resolveAsset = vi.fn(() => "");
  const src = dataUrl(
    JSON.stringify({
      buffers: [{ uri: "safe.bin" }],
      images: [{ uri: "https://example.com/a.png" }],
    }),
  );
  await expect(
    loadModel({ src, name: "model.gltf", resolveAsset }, new AbortController().signal),
  ).rejects.toThrow("Unsafe model resource");
  expect(resolveAsset).not.toHaveBeenCalled();
});

it("applies a sibling material to OBJ geometry", async () => {
  const src = dataUrl("mtllib colors.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl red\nf 1 2 3");
  const root = await loadModel(
    { src, name: "model.obj", resolveAsset: () => dataUrl("newmtl red\nKd 1 0 0") },
    new AbortController().signal,
  );
  const mesh = root.children[0];
  expect(mesh).toBeInstanceOf(Mesh);
  if (mesh instanceof Mesh) expect(mesh.material.color.getHex()).toBe(0xff0000);
  disposeModel(root);
});
