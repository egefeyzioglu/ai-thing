import * as THREE from "three";
import { gltfResources, modelAssetPath } from "./modelAssets";
import { readBoundedDocument } from "./readBoundedDocument";

export type ModelSource = {
  src: string;
  name: string;
  resolveAsset?: (relativePath: string) => string;
};

export function disposeModel(root: THREE.Object3D) {
  const textures = new Set<THREE.Texture>();
  root.traverse((node) => {
    if (node instanceof THREE.SkinnedMesh) node.skeleton?.dispose();
    if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) {
      node.geometry.dispose();
      for (const material of [node.material].flat()) {
        for (const prop of Object.values(material))
          if (prop instanceof THREE.Texture) textures.add(prop);
        material.dispose();
      }
    }
  });
  for (const texture of textures) {
    texture.dispose();
    if (typeof ImageBitmap !== "undefined" && texture.image instanceof ImageBitmap)
      texture.image.close();
  }
}

export async function loadModel({ src, name, resolveAsset }: ModelSource, signal: AbortSignal) {
  let remaining = 128 * 1024 * 1024;
  const read = async (url: string) => {
    const bytes = await readBoundedDocument(url, signal, remaining);
    remaining -= bytes.byteLength;
    return bytes;
  };
  const bytes = await read(src);
  signal.throwIfAborted();
  const manager = new THREE.LoadingManager();
  const assets = new Map<string, string>();
  manager.setURLModifier((url) => {
    if (url.startsWith("data:") || url.startsWith("blob:")) return url;
    const mapped = assets.get(url);
    if (!mapped) throw new Error("Blocked model resource");
    return mapped;
  });
  const sibling = async (uri: string) => {
    if (!resolveAsset) throw new Error("Missing model resource");
    return read(resolveAsset(modelAssetPath(uri)));
  };
  const type = name.split(".").pop()?.toLowerCase();
  switch (type) {
    case "glb":
    case "gltf": {
      const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
      const paths = gltfResources(bytes);
      if (paths.size > 128) throw new Error("Too many model resources");
      try {
        for (const uri of paths)
          assets.set(uri, URL.createObjectURL(new Blob([await sibling(uri)])));
        signal.throwIfAborted();
        const result = await new GLTFLoader(manager).parseAsync(bytes, "");
        result.scene.animations = result.animations;
        return result.scene;
      } finally {
        for (const url of assets.values()) URL.revokeObjectURL(url);
      }
    }
    case "obj":
    case "fbx": {
      // Both loaders discover textures during synchronous parsing. Defer
      // their reads so all requests consume the same sequential byte budget.
      const pending = new Map<string, THREE.Texture>();
      class DeferredTextures extends THREE.TextureLoader {
        override load(uri: string) {
          const cached = pending.get(uri);
          if (cached) return cached;
          const texture = new THREE.Texture();
          pending.set(uri, texture);
          return texture;
        }
      }
      manager.addHandler(/./, new DeferredTextures(manager));
      let root: THREE.Group;
      if (type === "fbx") {
        const { FBXLoader } = await import("three/addons/loaders/FBXLoader.js");
        root = new FBXLoader(manager).parse(bytes, "");
      } else {
        const { OBJLoader } = await import("three/addons/loaders/OBJLoader.js");
        const loader = new OBJLoader(manager);
        const text = new TextDecoder().decode(bytes);
        const library = /^\s*mtllib[ \t]+(.+)$/im.exec(text)?.[1]?.trim();
        if (library && resolveAsset) {
          const { MTLLoader } = await import("three/addons/loaders/MTLLoader.js");
          const path = library.replaceAll("\\", "/");
          const directory = path.slice(0, path.lastIndexOf("/") + 1);
          const materials = new TextDecoder().decode(await sibling(path));
          loader.setMaterials(new MTLLoader(manager).parse(materials, directory));
        }
        root = loader.parse(text);
      }
      try {
        if (pending.size > 128) throw new Error("Too many textures");
        for (const [uri, texture] of pending) {
          signal.throwIfAborted();
          const embedded = (type === "fbx" && uri.startsWith("blob:")) || uri.startsWith("data:");
          if (!embedded && !resolveAsset) continue;
          const data = embedded ? await read(uri) : await sibling(uri);
          texture.image = await createImageBitmap(new Blob([data]), { imageOrientation: "flipY" });
          texture.needsUpdate = true;
        }
        return root;
      } catch (error) {
        disposeModel(root);
        throw error;
      } finally {
        for (const uri of pending.keys())
          if (type === "fbx" && uri.startsWith("blob:")) URL.revokeObjectURL(uri);
      }
    }
    case "stl":
    case "ply": {
      const geometry =
        type === "stl"
          ? new (await import("three/addons/loaders/STLLoader.js")).STLLoader(manager).parse(bytes)
          : new (await import("three/addons/loaders/PLYLoader.js")).PLYLoader(manager).parse(bytes);
      const vertexColors = geometry.hasAttribute("color");
      if (type === "ply" && !geometry.index)
        return new THREE.Points(
          geometry,
          new THREE.PointsMaterial({ vertexColors, size: 2, sizeAttenuation: false }),
        );
      if (!geometry.hasAttribute("normal")) geometry.computeVertexNormals();
      return new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({ vertexColors, side: THREE.DoubleSide }),
      );
    }
    default:
      throw new Error("Unknown model format");
  }
}
