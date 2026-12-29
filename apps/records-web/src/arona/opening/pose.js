import { clothSkin, clothSolver, columns, frameSize, stepSeconds } from "../rig/plana-cloth.js";
import { AnimationClip, AnimationMixer, MathUtils } from "three";

// Native Three.js clips, sampled at 60 Hz after IK and lip sync. Body and
// camera tracks are shared. Only the jaw and mouth tracks differ by take.
export function animate(root, clips) {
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

const fps = 60;
const substeps = Math.round(1 / (fps * stepSeconds));

// Distribute a contact over the adjacent folds and nearby samples. Keep
// the waistband pinned, wrap at the back seam and never join the two ends
// of the film. Use the same filtered keys for the HD render and WebGL.
function soften(keys) {
  const row = columns * 3;
  let src = keys,
    dst = new Float32Array(keys.length);
  function filter(stride, amount) {
    for (let i = 0; i < src.length; i++) {
      const local = i % frameSize;
      let l = i - stride,
        r = i + stride;
      if (stride === 3) {
        if (local % row < 3) l += row;
        if (local % row >= row - 3) r -= row;
      }
      if (local < row || l < 0 || r >= src.length || (stride === row && local >= frameSize - row)) {
        dst[i] = src[i];
      } else {
        const weight = stride === row && local < row * 3 ? amount * 0.6 : amount;
        dst[i] = MathUtils.lerp(src[i], 0.5 * (src[l] + src[r]), weight);
      }
    }
    [src, dst] = [dst, src];
  }
  filter(row, 0.52);
  filter(row, 0.46);
  filter(3, 0.38);
  filter(frameSize, 0.5);
  filter(frameSize, 0.5);
  return src;
}

// Simulate in chronological order once, independently of display rate,
// audio take or orbit. A seek (including a backwards seek) is a lookup.
export async function recordDrape(root, pose, duration, signal) {
  signal.throwIfAborted();
  const count = Math.round(duration * fps);
  const data = new Float32Array((count + 1) * frameSize);
  const step = clothSolver(root);
  let start = performance.now();
  pose(0, false);
  const settle = Math.round(1 / stepSeconds);
  for (let k = -settle; k <= count * substeps; k++) {
    if (k > 0) pose(k * stepSeconds, false);
    if (k >= 0 && k % substeps === 0) step(data, (k / substeps) * frameSize);
    else step();
    if (performance.now() - start > 10) {
      // Allow the user to close the loading dialog even on a slow CPU.
      await (globalThis.scheduler?.yield?.() ?? new Promise((resolve) => setTimeout(resolve, 0)));
      signal.throwIfAborted();
      start = performance.now();
    }
  }
  return soften(data);
}

export async function drapedPose(root, clips, signal) {
  const pose = animate(root, clips);
  const keys = await recordDrape(root, pose, clips[0].duration, signal);
  const apply = clothSkin(root);
  return (time, original) => {
    apply(keys, MathUtils.clamp(time * fps, 0, keys.length / frameSize - 1));
    pose(time, original);
  };
}
