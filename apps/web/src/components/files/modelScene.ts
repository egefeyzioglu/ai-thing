import { observeResize } from "~/lib/observeResize";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

export function mountModel(
  canvas: HTMLCanvasElement,
  root: THREE.Object3D,
  progress: (time: number) => void,
) {
  const bounds = new THREE.Box3().setFromObject(root).getBoundingSphere(new THREE.Sphere());
  if (!Number.isFinite(bounds.radius) || bounds.radius < 0) throw new Error("Empty model");
  const radius = bounds.radius || 1;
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
  const nodes: { object: THREE.Object3D; depth: number }[] = [];
  function visit(object: THREE.Object3D, depth: number) {
    nodes.push({ object, depth });
    if (object instanceof THREE.Light) {
      importedLights.push(object);
      object.layers.set(1);
    }
    if (object instanceof THREE.PerspectiveCamera || object instanceof THREE.OrthographicCamera)
      cameras.push(object);
    for (const child of object.children) visit(child, depth + 1);
  }
  visit(root, 0);
  const solid = new THREE.MeshStandardMaterial({ color: 0xc7ced7, side: THREE.DoubleSide });
  const wire = new THREE.MeshBasicMaterial({ color: 0x5797df, wireframe: true });
  const mixer = new THREE.AnimationMixer(root);
  const clips = root.animations.filter((clip) => clip.duration > 0);
  let action = clips[0] && mixer.clipAction(clips[0]).play();
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x242830);
  const controls = new OrbitControls(orbit, canvas);
  let camera = orbit as (typeof cameras)[number];
  let frame = 0;
  let playing = false;
  let previous = 0;
  let visible = true;
  function draw(now: number) {
    frame = 0;
    if (playing && action && visible) {
      if (previous) mixer.update(Math.min((now - previous) / 1000, 0.1));
      previous = now;
      progress(action.time);
      invalidate();
    }
    renderer.render(scene, camera);
  }
  function invalidate() {
    if (!frame && visible) frame = requestAnimationFrame(draw);
  }
  function selectCamera(index: number) {
    camera = cameras[index] ?? orbit;
    controls.enabled = camera === orbit;
    resize();
  }
  function fitDistance() {
    const half = THREE.MathUtils.degToRad(orbit.fov / 2);
    return (radius * 1.12) / Math.sin(Math.min(half, Math.atan(Math.tan(half) * orbit.aspect)));
  }
  function fit() {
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
  controls.addEventListener("change", invalidate);
  fit();
  return {
    cameras,
    nodes,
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
      renderer.setClearColor(value);
      invalidate();
    },
    play(enabled: boolean) {
      playing = enabled;
      previous = 0;
      invalidate();
    },
    clip(index: number) {
      action?.stop();
      const clip = clips[index];
      if (clip) action = mixer.clipAction(clip).reset().play();
      mixer.update(0);
      progress(0);
      invalidate();
    },
    seek(time: number) {
      if (!action) return;
      action.time = Math.min(time, action.getClip().duration);
      mixer.update(0);
      progress(action.time);
      invalidate();
    },
    dispose() {
      stopObserving();
      visibility.disconnect();
      controls.dispose();
      cancelAnimationFrame(frame);
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
      solid.dispose();
      wire.dispose();
      renderer.dispose();
    },
  };
}
