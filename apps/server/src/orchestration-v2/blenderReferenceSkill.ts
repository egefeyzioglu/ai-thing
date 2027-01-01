// Keep this guidance in the provider's turn context, out of the saved user message.
const skill = `<blender_reference_skill>
When creating or modifying a Blender scene for image reference, follow these defaults unless the user specifies otherwise. This guidance does not request a render, edit or image generation on its own.
- Block out the composition, silhouettes, poses and camera framing first. Use simple geometry, distinct flat materials and readable lighting. Set the active camera and the intended output aspect ratio.
- Build an editable transform hierarchy in the .blend. Give each independently movable subject or prop a uniquely named Empty with root["ai_thing_role"] = "object". Use stable descriptive names like Scarlet and Scarlet_Left_Elbow. Collections alone do not move their contents.
- Give each poseable part an Empty with pivot["ai_thing_role"] = "part" at its actual joint. Parent torso to hips, head to torso at the neck, and shoulder → elbow → wrist to the torso. Parent rigid details to their part, held props to the gripping hand, and keep independent furniture separate. Leave decorative meshes untagged. Keep control scales at one. For existing objects preserve matrix_world when assigning a parent after updating the view layer.
- The preview selects the closest tagged object or part above a clicked mesh. Preserve these controls when editing. Preview transforms are parent-local glTF coordinates (Y up). Convert them to Blender coordinates (Z up) before applying. Verify the parent chain and pivot motion, restore the intended pose, and inspect a camera render before handing off the scene.
- For image generation use the approved camera render as a composition reference. Preserve framing, subject placement and pose while applying the requested visual style. Keep both the editable scene and its render in the project.
</blender_reference_skill>`;

export function blenderReferenceSkill(
  text: string,
  attachments: readonly { readonly name: string }[],
) {
  const sceneRequest =
    /\.blend\b|\bbpy\b|\bblender\b(?!\s+(?:bottle|smoothie|recipe))|\b3d[ -](?:reference|blockout|scene|mockup)\b|\b(?:reference|blockout) scene\b/i;
  return sceneRequest.test(text) || attachments.some((file) => /\.blend$/i.test(file.name))
    ? skill
    : "";
}
