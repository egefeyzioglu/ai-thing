import * as THREE from "three";
import { selectionPath } from "./modelSelection";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import {
  createTransformHistory,
  isVisible,
  pose,
  type Axis,
  type TransformMode,
} from "./modelTransforms";

export function createModelControls(
  canvas: HTMLCanvasElement,
  root: THREE.Object3D,
  orbit: THREE.PerspectiveCamera,
  radius: number,
  invalidate: () => void,
  refresh: () => void,
  pause: () => void,
) {
  // Register the gizmo first so it can disable orbit before the same pointerdown reaches it.
  const gizmo = new TransformControls(orbit, canvas);
  gizmo.setSize(0.78);
  const overlay = new THREE.Scene();
  overlay.add(gizmo.getHelper());
  const history = createTransformHistory(root);
  let selected: THREE.Object3D | undefined;
  let hit: THREE.Object3D | undefined;
  let path: THREE.Object3D[] = [];
  let mode: TransformMode = "translate";
  let start: ReturnType<typeof pose> | undefined;
  const controls = new OrbitControls(orbit, canvas);
  function changed() {
    invalidate();
    refresh();
  }
  function select(object?: THREE.Object3D, leaf = object) {
    if (gizmo.dragging) return;
    selected = object && isVisible(object) ? object : undefined;
    hit = selected && leaf && isVisible(leaf) ? leaf : selected;
    path = hit ? selectionPath(hit) : [];
    if (selected) {
      pause();
      gizmo.attach(selected);
    } else gizmo.detach();
    changed();
  }
  gizmo.addEventListener("change", invalidate);
  gizmo.addEventListener("mouseDown", () => {
    if (selected) start = pose(selected);
    controls.enabled = false;
  });
  gizmo.addEventListener("mouseUp", () => {
    if (selected && start) {
      if (!selected.position.equals(start.position) || !selected.rotation.equals(start.rotation))
        click = undefined;
      history.commit(selected, start);
    }
    start = undefined;
    controls.enabled = gizmo.camera === orbit;
    changed();
  });
  const events = new AbortController();
  const options = { signal: events.signal };
  let click: PointerEvent | undefined;
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      canvas.focus({ preventScroll: true });
      click = event.isPrimary && event.button === 0 ? event : undefined;
    },
    options,
  );
  canvas.addEventListener(
    "pointermove",
    (event) => {
      if (click && Math.hypot(event.clientX - click.clientX, event.clientY - click.clientY) > 4)
        click = undefined;
    },
    options,
  );
  canvas.addEventListener(
    "pointercancel",
    () => {
      click = undefined;
      if (gizmo.dragging) {
        gizmo.reset();
        gizmo.pointerUp(null);
      }
    },
    options,
  );
  canvas.addEventListener(
    "pointerup",
    (event) => {
      if (click?.pointerId !== event.pointerId) return;
      click = undefined;
      const rect = canvas.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.params.Points.threshold = ray.params.Line.threshold = radius * 0.01;
      ray.setFromCamera(
        new THREE.Vector2(
          (2 * (event.clientX - rect.left)) / rect.width - 1,
          1 - (2 * (event.clientY - rect.top)) / rect.height,
        ),
        gizmo.camera,
      );
      const leaf = ray.intersectObject(root).find((entry) => isVisible(entry.object))?.object;
      if (!leaf) return select();
      const targets = selectionPath(leaf);
      const index = selected && hit === leaf ? targets.indexOf(selected) + 1 : 0;
      select(targets[Math.min(index, targets.length - 1)], leaf);
    },
    options,
  );
  controls.addEventListener("change", invalidate);
  return {
    controls,
    overlay,
    get dragging() {
      return gizmo.dragging;
    },
    setCamera(camera: THREE.Camera) {
      gizmo.camera = camera;
      controls.enabled = camera === orbit && !gizmo.dragging;
    },
    dispose() {
      events.abort();
      gizmo.dispose();
      controls.dispose();
    },
    history,
    get selected() {
      return selected;
    },
    get path() {
      return path;
    },
    selectPathNode(node: THREE.Object3D) {
      if (path.includes(node)) select(node, hit);
    },
    get mode() {
      return mode;
    },
    select,
    setMode(next: TransformMode) {
      if (gizmo.dragging) return;
      mode = next;
      gizmo.setMode(mode);
      changed();
    },
    get snapping() {
      return gizmo.translationSnap !== null;
    },
    toggleSnap() {
      const enable = gizmo.translationSnap === null;
      gizmo.setTranslationSnap(enable ? 0.1 : null);
      gizmo.setRotationSnap(enable ? Math.PI / 12 : null);
      refresh();
    },
    setValue(kind: TransformMode, axis: Axis, value: number) {
      if (!selected || gizmo.dragging) return;
      history.set(selected, kind, axis, value);
      changed();
    },
    reset() {
      if (!selected || gizmo.dragging) return;
      history.reset(selected);
      changed();
    },
    step(forward: boolean) {
      if (gizmo.dragging) return;
      const object = history.step(forward);
      if (object) select(object);
    },
    toggleVisibility(object: THREE.Object3D) {
      object.visible = !object.visible;
      select(selected, hit);
    },
  };
}
