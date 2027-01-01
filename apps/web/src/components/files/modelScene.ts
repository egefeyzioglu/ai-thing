import { observeResize } from "~/lib/observeResize";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { OutlinePass } from "three/addons/postprocessing/OutlinePass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import * as THREE from "three";
import { articulated, selectionRole } from "./modelSelection";
import { createModelControls } from "./modelControls";

export function mountModel(
  canvas: HTMLCanvasElement,
  root: THREE.Object3D,
  progress: (time: number) => void,
  refresh: () => void,
) {
  const bounds = new THREE.Box3().setFromObject(root).getBoundingSphere(new THREE.Sphere());
  if (!Number.isFinite(bounds.radius) || bounds.radius < 0) throw new Error("Empty model");
  let radius = bounds.radius || 1;
  const scene = new THREE.Scene();
  const fill = new THREE.HemisphereLight(0xffffff, 0xb3bfd2, 1.75);
  const key = new THREE.DirectionalLight(0xffffff, 2.1);
  key.position.set(3, 5, 4);
  scene.add(root, fill, key);
  const orbit = new THREE.PerspectiveCamera(42);
  const cameras: (THREE.PerspectiveCamera | THREE.OrthographicCamera)[] = [orbit];
  // Imported lights can be many orders of magnitude brighter than the studio rig.
  // A separate layer keeps hierarchy visibility independent of the lighting preset.
  const importedLights: THREE.Light[] = [];
  const subjects: THREE.Object3D[] = [];
  let hasRoles = false;
  function visit(object: THREE.Object3D) {
    if (selectionRole(object)) hasRoles = true;
    if (articulated(object)) subjects.push(object);
    if (object instanceof THREE.Light) {
      importedLights.push(object);
      object.layers.set(1);
    }
    if (object instanceof THREE.PerspectiveCamera || object instanceof THREE.OrthographicCamera)
      cameras.push(object);
    for (const child of object.children) visit(child);
  }
  visit(root);
  const solid = new THREE.MeshStandardMaterial({ color: 0xc7ced7, side: THREE.DoubleSide });
  const wire = new THREE.MeshBasicMaterial({ color: 0x5797df, wireframe: true });
  const mixer = new THREE.AnimationMixer(root);
  const clips = root.animations.filter((clip) => clip.duration > 0);
  let action = clips[0] && mixer.clipAction(clips[0]).play();
  if (action) mixer.update(0);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  scene.background = new THREE.Color(0x242830);
  let camera = orbit as (typeof cameras)[number];
  let frame = 0;
  let playing = false;
  let previous = 0;
  let visible = true;
  const editor = createModelControls(canvas, root, orbit, radius, invalidate, refresh, () => {
    playing = false;
  });
  const { controls, overlay, history, select } = editor;
  function createOutline() {
    const composer = new EffectComposer(renderer);
    const render = new RenderPass(scene, camera);
    const outline = new OutlinePass(
      renderer.getDrawingBufferSize(new THREE.Vector2()),
      scene,
      camera,
    );
    outline.visibleEdgeColor.set(0x64c5ff);
    outline.hiddenEdgeColor.set(0x102030);
    outline.edgeStrength = 4;
    const output = new OutputPass();
    composer.addPass(render);
    composer.addPass(outline);
    composer.addPass(output);
    return { composer, render, outline, output };
  }
  let selection: ReturnType<typeof createOutline> | undefined;
  function disposeOutline() {
    selection?.outline.dispose();
    selection?.output.dispose();
    selection?.composer.dispose();
    selection = undefined;
  }
  // OutlinePass only draws meshes. Keep point clouds and line models visible too.
  const fallback = new THREE.Box3Helper(new THREE.Box3(), 0x64c5ff);
  overlay.add(fallback);
  function draw(now: number) {
    frame = 0;
    if (playing && action && visible) {
      if (previous) mixer.update(Math.min((now - previous) / 1000, 0.1));
      previous = now;
      progress(action.time);
      invalidate();
    }
    const selected = editor.selected;
    if (!selected) {
      renderer.render(scene, camera);
      return;
    }
    let hasMesh = false;
    selected.traverseVisible((node) => {
      if (node instanceof THREE.Mesh) hasMesh = true;
    });
    fallback.visible = !hasMesh;
    if (hasMesh) {
      selection ??= createOutline();
      selection.render.camera = selection.outline.renderCamera = camera;
      selection.outline.selectedObjects = [selected];
      selection.composer.render();
    } else {
      renderer.render(scene, camera);
      fallback.box.setFromObject(selected);
    }
    // Keep shading overrides off the colored handles.
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(overlay, camera);
    renderer.autoClear = true;
  }
  function invalidate() {
    if (!frame && visible) frame = requestAnimationFrame(draw);
  }
  function selectCamera(index: number) {
    const next = cameras[index] ?? orbit;
    // OutlinePass compiles depth conversion for its initial projection.
    if (next.type !== camera.type) disposeOutline();
    camera = next;
    editor.setCamera(camera);
    resize();
  }
  function fitDistance() {
    const half = THREE.MathUtils.degToRad(orbit.fov / 2);
    return (radius * 1.12) / Math.sin(Math.min(half, Math.atan(Math.tan(half) * orbit.aspect)));
  }
  function fit(focusSubjects = false) {
    const box = new THREE.Box3();
    if (focusSubjects) for (const subject of subjects) box.expandByObject(subject);
    if (box.isEmpty()) box.setFromObject(root);
    box.getBoundingSphere(bounds);
    radius = bounds.radius || 1;
    selectCamera(0);
    const distance = fitDistance();
    orbit.near = radius / 1000;
    orbit.far = distance * 100;
    orbit.position.set(1, 0.65, 1.5).setLength(distance).add(bounds.center);
    controls.target.copy(bounds.center);
    controls.maxDistance = distance * 50;
    orbit.updateProjectionMatrix();
    controls.update();
    invalidate();
  }
  function resize() {
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    renderer.setSize(width, height, false);
    selection?.composer.setSize(width, height);
    if (camera === orbit) {
      // Keep the same framing when the explorer changes width or fullscreen opens.
      const previousDistance = fitDistance();
      orbit.aspect = width / height;
      const distance = fitDistance();
      orbit.position
        .sub(controls.target)
        .multiplyScalar(distance / previousDistance)
        .add(controls.target);
      orbit.far = distance * 100;
      controls.maxDistance = distance * 50;
    } else if (camera instanceof THREE.PerspectiveCamera) camera.aspect = width / height;
    else {
      const center = (camera.left + camera.right) / 2;
      const extent = ((camera.top - camera.bottom) * width) / height / 2;
      camera.left = center - extent;
      camera.right = center + extent;
    }
    camera.updateProjectionMatrix();
    invalidate();
  }
  const stopObserving = observeResize(canvas, resize);
  const visibility = new IntersectionObserver((entries) => {
    visible = entries[0]?.isIntersecting ?? false;
    previous = 0;
    invalidate();
  });
  visibility.observe(canvas);
  // Studio backdrops can dwarf the subjects. Fit still reveals the entire set.
  fit(true);
  return {
    editor,
    transformPrompt(file: string) {
      const text = history.prompt(file);
      if (!action) return text;
      const clip = action.getClip();
      return (
        text +
        "\nThe preview was paused on clip " +
        JSON.stringify(clip.name || clips.indexOf(clip) + 1) +
        " at " +
        action.time +
        " s. The starting transforms describe the displayed pose, which may differ from the rest pose."
      );
    },
    get playing() {
      return playing;
    },
    cameras,
    root,
    hasRoles,
    hasSceneLights: importedLights.length > 0,
    clips,
    fit,
    selectCamera,
    invalidate,
    shading(index: number) {
      scene.overrideMaterial = [null, solid, wire][index] ?? null;
      invalidate();
    },
    light(index: number) {
      fill.visible = key.visible = index !== 3;
      for (const light of importedLights) light.layers.set(index === 3 ? 0 : 1);
      fill.intensity = index === 1 ? 3 : index === 2 ? 0.5 : 1.75;
      key.intensity = index === 1 ? 0 : index === 2 ? 4 : 2.1;
      key.position.x = index === 2 ? -5 : 3;
      invalidate();
    },
    background(value: string) {
      scene.background = new THREE.Color(value);
      invalidate();
    },
    play(enabled: boolean) {
      if (history.changed || editor.dragging) return;
      if (enabled) {
        history.clearHistory();
        select();
      }
      playing = enabled;
      refresh();
      previous = 0;
      invalidate();
    },
    clip(index: number) {
      if (history.changed || editor.dragging) return;
      history.clearHistory();
      select();
      action?.stop();
      const clip = clips[index];
      if (clip) action = mixer.clipAction(clip).reset().play();
      mixer.update(0);
      progress(0);
      invalidate();
    },
    seek(time: number) {
      if (!action || history.changed || editor.dragging) return;
      history.clearHistory();
      select();
      action.time = Math.min(time, action.getClip().duration);
      mixer.update(0);
      progress(action.time);
      invalidate();
    },
    dispose() {
      stopObserving();
      visibility.disconnect();
      editor.dispose();
      cancelAnimationFrame(frame);
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
      solid.dispose();
      wire.dispose();
      fallback.dispose();
      disposeOutline();
      renderer.dispose();
    },
  };
}
