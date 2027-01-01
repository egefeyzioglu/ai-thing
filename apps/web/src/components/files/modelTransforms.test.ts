import { expect, it } from "vite-plus/test";
import { Group, Mesh } from "three";
import { createTransformHistory, pose } from "./modelTransforms";

it("groups a drag into one edit and restores the imported pose across reset and redo", () => {
  const model = new Group();
  model.position.x = 3;
  model.rotation.set(1, 2, 3, "ZYX");
  const history = createTransformHistory(model);
  const before = pose(model);
  model.position.x += 1;
  model.position.x += 2;
  history.commit(model, before);
  history.set(model, "rotate", "y", 90);
  expect(model.rotation.y).toBeCloseTo(Math.PI / 2);
  history.reset(model);
  expect(pose(model)).toEqual(before);
  expect(history.changed).toBe(0);
  history.step(false);
  expect(model.position.x).toBe(6);
  expect(history.changed).toBe(1);
  history.step(false);
  expect(model.rotation.equals(before.rotation)).toBe(true);
  history.step(false);
  expect(history.canUndo).toBe(false);
  expect(history.changed).toBe(0);
  history.step(true);
  expect(model.position.x).toBe(6);
  history.set(model, "translate", "z", NaN);
  history.set(model, "translate", "x", 6);
  expect(history.canRedo).toBe(true);
  history.set(model, "translate", "x", 9);
  expect(history.canRedo).toBe(false);
});

it("sends only outstanding local transforms and distinguishes siblings with the same name", () => {
  const parent = new Group();
  parent.position.x = 12;
  const left = new Mesh();
  const right = new Mesh();
  left.name = right.name = "Wheel";
  parent.add(left, right);
  const history = createTransformHistory(parent);
  history.set(left, "translate", "x", -2);
  history.set(right, "translate", "x", 2);
  history.set(right, "rotate", "z", 45);
  history.reset(left);
  const lines = history.prompt("car.blend").split("\n");
  expect(lines).toHaveLength(2);
  expect(lines[0]).toContain("car.blend");
  expect(JSON.parse(lines[1]!)).toMatchObject({
    path: [
      { name: "Group", index: 0 },
      { name: "Wheel", index: 1 },
    ],
    from: { position: [0, 0, 0] },
    to: { position: [2, 0, 0], rotationDegrees: [0, 0, 45], order: "XYZ" },
  });
});
