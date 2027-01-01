import type { Object3D } from "three";

export function selectionRole(node: Object3D) {
  const role: unknown = node.userData.ai_thing_role;
  return role === "object" || role === "part" ? role : undefined;
}

// Stop at the nearest independent object, even for props held by another object.
export function selectionPath(leaf: Object3D) {
  const path = [];
  for (let node: Object3D | null = leaf; node; node = node.parent) {
    path.push(node);
    if (selectionRole(node) === "object") return path.reverse();
  }
  return [leaf];
}

export function displayName(node: Object3D) {
  const name = node.name || node.type;
  const group = selectionPath(node)[0] ?? node;
  return (
    group !== node && name.startsWith(group.name + "_") ? name.slice(group.name.length + 1) : name
  ).replaceAll("_", " ");
}

export function articulated(node: Object3D) {
  return (
    selectionRole(node) === "object" &&
    node.children.some((child) => selectionRole(child) === "part")
  );
}

// Sort only the presentation. The original child indices identify nodes in chat.
export function hierarchyRows(root: Object3D, expanded: ReadonlySet<string>, search = "") {
  const rows: { object: Object3D; depth: number }[] = [];
  const query = search.trim().toLowerCase();
  const matches = new Set<Object3D>();
  if (query)
    root.traverse((node) => {
      if (!(node.name || node.type).replaceAll("_", " ").toLowerCase().includes(query)) return;
      for (
        let parent: Object3D | null = node;
        parent && !matches.has(parent);
        parent = parent.parent
      ) {
        matches.add(parent);
        if (parent === root) break;
      }
    });
  const priority = (node: Object3D) => (articulated(node) ? 0 : selectionRole(node) ? 1 : 2);
  function visit(object: Object3D, depth: number) {
    if (query && !matches.has(object)) return;
    rows.push({ object, depth });
    if (!query && !expanded.has(object.uuid)) return;
    for (const child of object.children.toSorted((a, b) => priority(a) - priority(b)))
      visit(child, depth + 1);
  }
  visit(root, 0);
  return rows;
}
