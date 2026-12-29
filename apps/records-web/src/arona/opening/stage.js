import {
  AnimationClip,
  AnimationMixer,
  BufferAttribute,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import motion from "../../assets/arona/opening-motion.bin?url";
import { readModel, readPacked } from "../models.js";
import { releaseScene } from "../rig/stage.js";
import { portraitLights } from "../rig/portrait-light.js";
import { viewRig } from "../rig/view-rig.js";
import { classroom } from "./room.js";
import { D, V, ramp } from "./time.js";
import { entrance, titles } from "./titles.js";

// Native Three.js clips, sampled at 60 Hz after IK and lip sync. Body and
// camera tracks are shared. Only the jaw and mouth tracks differ by take.
function animate(root, clips) {
  const mixer = new AnimationMixer(root);
  const actions = clips.map((data) => {
    const action = mixer.clipAction(AnimationClip.parse(data)).play();
    action.paused = true;
    return action;
  });
  return (t, original) => {
    for (const [i, action] of actions.entries()) {
      action.time = t;
      action.enabled = i === 0 || i === (original ? 2 : 1);
    }
    mixer.update(0);
    root.updateMatrixWorld(true);
  };
}

// MeshoptSimplifier reduced only the index lists, offline. Keep the original
// vertices, normals, skin weights and expression targets in both levels.
function motionDetail(root, indices) {
  const levels = [];
  for (const [name, [count, triangles]] of Object.entries(indices)) {
    const geometry = root.getObjectByName(name)?.geometry;
    const full = geometry?.index;
    if (full?.count !== count) continue;
    const fast = new BufferAttribute(new full.array.constructor(triangles), 1);
    levels.push({ geometry, full, fast });
  }
  return (moving) => {
    for (const { geometry, full, fast } of levels) geometry.setIndex(moving ? fast : full);
  };
}

// The orbit is relative to the moving lens. A paused orbit never rewrites
// an animation track, and resetting it always returns to the same shot.
function cameraRig(canvas, track, cast, redraw) {
  const program = new PerspectiveCamera(20, 16 / 9, 0.15, 42);
  const seek = animate(program, track);
  const camera = program.clone();
  const offset = new PerspectiveCamera();
  offset.position.z = 1;
  const controls = new OrbitControls(offset, canvas);
  controls.minDistance = 0.49;
  controls.maxDistance = 1.45;
  controls.minPolarAngle = 68 * D;
  controls.maxPolarAngle = 94 * D;
  controls.enablePan = false;
  controls.rotateSpeed = 0.56;
  controls.addEventListener("change", redraw);
  const target = V();
  const heads = new Map(
    cast.map(({ id, scene }) => [id, scene.getObjectByName(id === "abe" ? "head" : "Head")]),
  );

  function frame(t, view) {
    if (view === "auto") {
      seek(t);
      camera.fov = 19.6 + 0.279 * ramp(t, 4.274, 5.874) + 0.341 * ramp(t, 8.69, 9.52);
      program.getWorldDirection(target);
      const distance = -program.position.z / target.z;
      target.multiplyScalar(distance).add(program.position);
      camera.position
        .copy(offset.position)
        .multiplyScalar(distance)
        .applyQuaternion(program.quaternion)
        .add(target);
    } else {
      const head = view === "abe" && t < 5.05 ? null : heads.get(view);
      if (head) {
        head.getWorldPosition(target);
        target.y += view === "abe" ? -0.048 : 0.037;
      } else {
        target.set(0, 0.86, 0);
      }
      camera.position
        .copy(offset.position)
        .multiplyScalar(head ? 2.207 : 6.31)
        .add(target);
      camera.position.y += head ? 0.12 : 0.42;
      camera.fov = 20.18;
    }
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return camera;
  }
  return { controls, frame };
}

export async function createStage(canvas, signal, events) {
  const context = canvas.getContext("2d", { alpha: false });
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, stencil: true });
  const width =
    16 * Math.ceil(Math.min(1440, Math.max(640, canvas.clientWidth * devicePixelRatio)) / 16);
  const height = (width * 9) / 16;
  const scene = new Scene();
  const cast = [];
  let dragging = false;
  let slow = false;
  let revision = 0;
  let refine = 0;
  let set,
    rig,
    disposed = false;
  const failed = () => events.failed();

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(refine);
    renderer.domElement.removeEventListener("webglcontextlost", failed);
    rig?.controls.dispose();
    for (const actor of cast) {
      actor.light?.dispose();
      releaseScene(actor.scene, actor.fabric, actor.ties);
    }
    if (set) {
      set.draw.dispose();
      releaseScene(set.room);
    }
    renderer.dispose();
    renderer.forceContextLoss();
  }

  try {
    renderer.domElement.addEventListener("webglcontextlost", failed);
    canvas.width = width;
    canvas.height = height;
    context.setTransform(width / 1920, 0, 0, height / 1080, 0, 0);
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x9fceff, 0);
    const progress = (i) => (fraction) => events.progress((i + fraction) / 4);
    const clips = await (await readPacked(motion, signal, progress(0))).json();
    // Decode one model at a time to bound peak memory on mobile.
    for (const [id, model] of [
      ["arona", 3],
      ["plana", "plana"],
      ["abe", "abe"],
    ]) {
      signal.throwIfAborted();
      const {
        scene: root,
        fabric,
        ties,
      } = await readModel(model, false, signal, progress(cast.length + 1));
      const actor = { id, scene: root, fabric, ties };
      cast.push(actor);
      actor.pose = animate(root, clips[id]);
      actor.detail = motionDetail(root, clips.indices[id]);
      if (id === "abe") {
        const materials = new Set();
        root.traverse((part) => {
          if (part.isMesh) materials.add(part.material);
        });
        actor.light = portraitLights(renderer, scene, materials);
        actor.light.preset("light");
      } else {
        actor.light = viewRig(root, renderer, fabric, id === "plana");
      }
      scene.add(root);
    }
    await document.fonts.load(
      '800 48px "LINE Seed JP"',
      "こんにちアロナ！プラシンゾー安倍ちゃんねるです",
    );
    signal.throwIfAborted();
    set = classroom(renderer, width, height);
    rig = cameraRig(canvas, clips.camera, cast, () => {
      revision++;
      events.redraw();
    });
    rig.controls.addEventListener("start", () => {
      dragging = true;
    });
    rig.controls.addEventListener("end", () => {
      dragging = false;
      events.redraw();
    });
  } catch (error) {
    dispose();
    throw error;
  }

  const [arona, plana, guest] = cast;
  const blit = () => context.drawImage(renderer.domElement, 0, 0, 1920, 1080);
  let lastFrame, lastQuick;
  function draw(t, { original, view, effects, playing }) {
    if (disposed) return;
    // Seeking fires several media events for the same frame. Draw it once.
    // Give slow renderers time to process input before refining a still.
    const frame = [t, original, view, effects, revision].join("/");
    const active = playing || dragging;
    const quick = active || (slow && (lastFrame !== frame || refine !== 0));
    if (lastFrame === frame && lastQuick === quick) return;
    lastFrame = frame;
    lastQuick = quick;
    clearTimeout(refine);
    refine = 0;
    if (effects && t <= 0.912) {
      titles(context, t, null, cast, original);
      return;
    }
    const start = performance.now();
    guest.scene.visible = t >= 5.05;
    for (const actor of cast) {
      actor.detail(slow && quick);
      actor.pose(t, original);
    }
    const camera = rig.frame(t, view);
    arona.light(camera);
    plana.light(camera);
    set.contact(cast, t);
    set.furniture.visible = camera.position.z > 0;
    set.draw(t, camera, quick);
    // Layer the flash between the guest and both hosts only on the frontal shot.
    const reveal =
      effects &&
      t >= 5.05 &&
      t < 5.548 &&
      view === "auto" &&
      Math.abs(rig.controls.getAzimuthalAngle()) < 0.32;
    if (reveal) {
      blit();
      renderer.autoClear = true;
      arona.scene.visible = plana.scene.visible = false;
      renderer.render(scene, camera);
      context.globalAlpha = ramp(t, 5.05, 5.243);
      blit();
      context.globalAlpha = 1;
      entrance(context, t, 1);
      arona.scene.visible = plana.scene.visible = true;
      guest.scene.visible = false;
    } else {
      renderer.autoClear = false;
      renderer.clear(false, true, true);
    }
    renderer.render(scene, camera);
    blit();
    if (effects) titles(context, t, camera, cast, original);
    if (performance.now() - start > (quick ? 50 : 1000)) slow = true;
    if (quick && !active) {
      refine = setTimeout(() => {
        refine = 0;
        events.redraw();
      }, 450);
    }
    if (renderer.getContext().isContextLost()) throw Error("WebGL context lost");
  }

  const { controls } = rig;
  return {
    draw,
    dispose,
    reset: () => controls.reset(),
    rotate: (x, y) => {
      controls.rotateLeft(x * D);
      controls.rotateUp(y * D);
    },
    zoom: (factor) => controls.dollyIn(factor),
  };
}
