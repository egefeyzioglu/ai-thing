import { expect, it } from "vite-plus/test";
import { Group, Mesh } from "three";
import { displayName, hierarchyRows, selectionPath } from "./modelSelection";

it("selects the nearest control without crossing another object's boundary", () => {
  const player = new Group();
  player.userData.ai_thing_role = "object";
  const arm = new Group();
  const wrist = new Group();
  arm.userData.ai_thing_role = wrist.userData.ai_thing_role = "part";
  const hand = new Mesh();
  const prop = new Group();
  prop.userData.ai_thing_role = "object";
  const card = new Mesh();
  player.add(arm);
  arm.add(wrist);
  wrist.add(hand, prop);
  prop.add(card);
  expect(selectionPath(hand).map((node) => node.uuid)).toEqual(
    [player, arm, wrist, hand].map((node) => node.uuid),
  );
  expect(selectionPath(card).map((node) => node.uuid)).toEqual([prop.uuid, card.uuid]);
  expect(selectionPath(new Mesh())).toHaveLength(1);
});

it("prioritizes poseable objects and hides collapsed details without reordering the model", () => {
  const root = new Group();
  const player = new Group();
  player.userData.ai_thing_role = "object";
  const head = new Group();
  head.userData.ai_thing_role = "part";
  const chair = new Group();
  chair.userData.ai_thing_role = "object";
  const nose = new Mesh();
  const torso = new Mesh();
  head.add(nose);
  player.add(torso, head);
  root.add(chair, player);
  const expanded = new Set([root.uuid]);
  const visible = () => hierarchyRows(root, expanded).map((row) => row.object.uuid);
  expect(visible()).toEqual([root.uuid, player.uuid, chair.uuid]);
  expanded.add(player.uuid);
  expect(visible()).toEqual([root.uuid, player.uuid, head.uuid, torso.uuid, chair.uuid]);
  expect(player.children[0]).toBe(torso);
});

it("keeps the torso in both the click path and search results", () => {
  const root = new Group();
  const player = new Group();
  player.name = "Scarlet";
  player.userData.ai_thing_role = "object";
  const torso = new Group();
  torso.name = "Scarlet_Torso";
  const head = new Group();
  head.name = "Scarlet_Head";
  torso.userData.ai_thing_role = head.userData.ai_thing_role = "part";
  const nose = new Mesh();
  nose.name = "Nose";
  root.add(player);
  player.add(torso);
  torso.add(head);
  head.add(nose, new Mesh());
  expect(selectionPath(nose).map(displayName)).toEqual(["Scarlet", "Torso", "Head", "Nose"]);
  const expanded = new Set<string>();
  expect(hierarchyRows(root, expanded, "nOsE").map(({ object }) => displayName(object))).toEqual([
    "Group",
    "Scarlet",
    "Torso",
    "Head",
    "Nose",
  ]);
  expect(hierarchyRows(root, expanded, "Missing")).toEqual([]);
  expect(hierarchyRows(root, expanded)).toHaveLength(1);
});
