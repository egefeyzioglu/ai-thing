import { expect, it } from "vite-plus/test";
import { blenderReferenceSkill } from "./blenderReferenceSkill.ts";

it("guides scene creation, transform handoffs and Blender attachments", () => {
  for (const prompt of [
    "Make a 3D reference for this poster",
    "Build this scene in Blender",
    'Apply these preview transforms to "cards.blend".',
  ]) {
    expect(blenderReferenceSkill(prompt, [])).toContain("ai_thing_role");
  }
  expect(blenderReferenceSkill("Adjust the pose", [{ name: "Cards.BLEND" }])).toContain(
    "matrix_world",
  );
});

it("leaves ordinary coding and image prompts alone", () => {
  expect(blenderReferenceSkill("Fix the login screen", [])).toBe("");
  expect(blenderReferenceSkill("Paint a sunset", [{ name: "sample.png" }])).toBe("");
});
