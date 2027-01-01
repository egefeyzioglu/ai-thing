import { MathUtils, type Object3D } from "three";

export type TransformMode = "translate" | "rotate";
export type Axis = "x" | "y" | "z";

export function pose(object: Object3D) {
  return { position: object.position.clone(), rotation: object.rotation.clone() };
}
type Pose = ReturnType<typeof pose>;
type Edit = { object: Object3D; before: Pose; after: Pose };

function restore(object: Object3D, value: Pose) {
  object.position.copy(value.position);
  object.rotation.copy(value.rotation);
  object.updateMatrix();
}

function describe({ position, rotation }: Pose) {
  return {
    position: position.toArray(),
    rotationDegrees: [rotation.x, rotation.y, rotation.z].map(MathUtils.radToDeg),
    order: rotation.order,
  };
}

function path(object: Object3D, root: Object3D) {
  const parts = [];
  for (let node: Object3D | null = object; node; node = node.parent) {
    parts.unshift({
      name: node.name || node.type,
      index: node === root ? 0 : node.parent?.children.indexOf(node),
    });
    if (node === root) break;
  }
  return parts;
}

export function isVisible(object: Object3D) {
  for (let node: Object3D | null = object; node; node = node.parent) {
    if (!node.visible) return false;
  }
  return true;
}

export function createTransformHistory(root: Object3D) {
  const undo: Edit[] = [];
  const redo: Edit[] = [];
  const originals = new Map<Object3D, Pose>();

  function record(object: Object3D, before: Pose) {
    const original = originals.get(object) ?? before;
    if (object.position.equals(original.position) && object.rotation.equals(original.rotation)) {
      originals.delete(object);
    } else originals.set(object, original);
  }

  function commit(object: Object3D, before: Pose) {
    if (object.position.equals(before.position) && object.rotation.equals(before.rotation)) return;
    object.updateMatrix();
    record(object, before);
    undo.push({ object, before, after: pose(object) });
    redo.length = 0;
  }

  return {
    commit,
    get changed() {
      return originals.size;
    },
    get canUndo() {
      return undo.length > 0;
    },
    get canRedo() {
      return redo.length > 0;
    },
    has(object: Object3D) {
      return originals.has(object);
    },
    set(object: Object3D, mode: TransformMode, axis: Axis, value: number) {
      if (!Number.isFinite(value)) return;
      const before = pose(object);
      if (mode === "translate") object.position[axis] = value;
      else object.rotation[axis] = MathUtils.degToRad(value);
      commit(object, before);
    },
    reset(object: Object3D) {
      const original = originals.get(object);
      if (!original) return;
      const before = pose(object);
      restore(object, original);
      commit(object, before);
    },
    step(forward: boolean) {
      const edit = (forward ? redo : undo).pop();
      if (!edit) return;
      const { object, before, after } = edit;
      restore(object, forward ? after : before);
      record(object, forward ? before : after);
      (forward ? undo : redo).push(edit);
      return object;
    },
    clearHistory() {
      undo.length = 0;
      redo.length = 0;
    },
    prompt(file: string) {
      const edits = Array.from(originals, ([object, original]) => ({
        path: path(object, root),
        from: describe(original),
        to: describe(pose(object)),
      }));
      return [
        `Apply these preview transforms to ${JSON.stringify(file)}. Values are parent-local XYZ coordinates and Euler angles in the Three.js preview (Y up). Convert to the source axes and units as needed. Path indices are zero-based.`,
        ...edits.map((edit) => JSON.stringify(edit)),
      ].join("\n");
    },
  };
}
