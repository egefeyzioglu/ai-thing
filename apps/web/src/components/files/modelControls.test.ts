import { afterEach, expect, it, vi } from "vite-plus/test";
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera } from "three";
import { createModelControls } from "./modelControls";

afterEach(() => vi.unstubAllGlobals());

it("picks visible geometry, drags a handle without orbiting, and restores orbit afterwards", () => {
  const document = new EventTarget();
  vi.stubGlobal("document", document);
  const canvas = Object.assign(new EventTarget(), {
    style: {},
    ownerDocument: document,
    getRootNode: () => document,
    clientWidth: 400,
    clientHeight: 400,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
    focus() {},
    setPointerCapture() {},
    releasePointerCapture() {},
  }) as unknown as HTMLCanvasElement;
  const root = new Group();
  new Group().add(root);
  const cube = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
  root.add(cube);
  const camera = new PerspectiveCamera(42);
  camera.position.set(1, 0.65, 1.5);
  const noop = () => {};
  const scene = createModelControls(canvas, root, camera, 1, noop, noop, noop);
  camera.updateMatrixWorld();
  root.updateMatrixWorld();
  const pointer = (type: string, x: number, y: number) => {
    canvas.dispatchEvent(
      Object.assign(new Event(type), {
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: type === "pointermove" ? -1 : 0,
        clientX: x,
        clientY: y,
      }),
    );
  };
  try {
    pointer("pointerdown", 200, 200);
    pointer("pointerup", 200, 200);
    expect(scene.selected).toBe(cube);
    scene.overlay.updateMatrixWorld();

    const initial = camera.position.clone();
    pointer("pointerdown", 200, 200);
    pointer("pointermove", 220, 220);
    pointer("pointermove", 240, 240);
    pointer("pointerup", 240, 240);
    expect(cube.position.length()).toBeGreaterThan(0);
    expect(camera.position.equals(initial)).toBe(true);
    scene.step(false);
    expect(cube.position.length()).toBe(0);
    expect(scene.history.canUndo).toBe(false);
    scene.setMode("rotate");
    scene.toggleSnap();
    scene.overlay.updateMatrixWorld();
    const original = cube.quaternion.clone();
    pointer("pointerdown", 210, 210);
    pointer("pointermove", 242, 226);
    pointer("pointerup", 242, 226);
    const angle = cube.quaternion.angleTo(original);
    expect(angle).toBeGreaterThan(0);
    expect(angle / (Math.PI / 12)).toBeCloseTo(Math.round(angle / (Math.PI / 12)));
    expect(camera.position.equals(initial)).toBe(true);
    scene.reset();
    expect(cube.quaternion.angleTo(original)).toBeCloseTo(0);

    scene.toggleVisibility(root);
    expect(scene.selected).toBeUndefined();
    pointer("pointerdown", 200, 200);
    pointer("pointerup", 200, 200);
    expect(scene.selected).toBeUndefined();
    pointer("pointerdown", 20, 20);
    pointer("pointermove", 60, 60);
    pointer("pointerup", 60, 60);
    expect(camera.position.distanceTo(initial)).toBeGreaterThan(0);
    scene.controls.reset();
    camera.updateMatrixWorld();
    scene.toggleVisibility(root);
    const part = new Group();
    root.userData.ai_thing_role = "object";
    part.userData.ai_thing_role = "part";
    root.add(part);
    part.add(cube);
    root.updateMatrixWorld();
    pointer("pointerdown", 200, 200);
    pointer("pointerup", 200, 200);
    expect(scene.selected).toBe(root);
    const click = () => {
      scene.overlay.updateMatrixWorld();
      pointer("pointerdown", 200, 200);
      pointer("pointerup", 200, 200);
    };
    expect(scene.path.map((node) => node.uuid)).toEqual([root.uuid, part.uuid, cube.uuid]);
    click();
    expect(scene.selected).toBe(part);
    click();
    expect(scene.selected).toBe(cube);
    click();
    expect(scene.selected).toBe(cube);
    scene.selectPathNode(root);
    expect(scene.selected).toBe(root);
    click();
    expect(scene.selected).toBe(part);
    scene.select();
    click();
    expect(scene.selected).toBe(root);
  } finally {
    scene.dispose();
    cube.geometry.dispose();
    cube.material.dispose();
  }
});
