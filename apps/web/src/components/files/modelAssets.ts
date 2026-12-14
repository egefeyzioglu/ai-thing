// Only pass decoded, project-relative paths to the host's authenticated URL builder.
export function modelAssetPath(uri: string) {
  const path = decodeURIComponent(uri)
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "");
  if (
    !path ||
    path !== path.trim() ||
    path.startsWith("/") ||
    /[:?#%\p{Cc}]/u.test(path) ||
    path.split("/").includes("..")
  ) {
    throw new Error("Unsafe model resource");
  }
  return path;
}

export function gltfResources(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  const binary = view.getUint32(0, true) === 0x46546c67;
  const json = binary ? new Uint8Array(bytes, 20, view.getUint32(12, true)) : new Uint8Array(bytes);
  type Resource = { uri?: string };
  const doc = JSON.parse(new TextDecoder().decode(json)) as {
    buffers?: Resource[];
    images?: Resource[];
  };
  const paths = new Set<string>();
  for (const { uri } of [...(doc.buffers ?? []), ...(doc.images ?? [])]) {
    if (uri !== undefined && !uri.startsWith("data:")) {
      modelAssetPath(uri);
      paths.add(uri);
    }
  }
  return paths;
}
