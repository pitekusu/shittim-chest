import { MathUtils, Vector3 } from "three";

export const portraitAngles = { yaw: -11, pitch: 2.3 };
export const portraitScales = {
  full: 1.938,
  waist: 0.865,
  head: 0.423,
  collar: 0.348,
  hem: 0.444,
  oxfords: 0.423,
};
const vec = (...args) => new Vector3(...args);
const { smoothstep, lerp } = MathUtils;

// An adult silhouette needs a different frame from the chibi and students.
// Keep the floor fixed in full-body shots. Only close-ups track the gesture.
export function portraitFrame(stage) {
  const { state: s, bones, scales, player } = stage;
  const motion = player.clips[player.index].name;
  const aspect = stage.width / stage.height;
  const offer = motion === "Present",
    wave = motion === "Greeting";
  const face = bones.eye_l.getWorldPosition(vec()).lerp(bones.eye_r.getWorldPosition(vec()), 0.5);
  const head = bones.head.getWorldPosition(vec());
  face.lerp(head, 0.28);
  const upper = head.clone().lerp(vec(0, 1.34, 0.098), 0.38);
  upper.x += offer ? 0.113 : wave ? -0.076 : 0;
  upper.y -= offer ? 0.105 : wave ? 0.086 : 0.013;
  const floor = vec(0, 0.873, 0.027);
  const q = s.scale;
  const focus = 1 - smoothstep(q, scales.head, scales.full);
  const top = smoothstep(q, scales.head, scales.waist);
  const body = smoothstep(q, scales.waist, scales.full);
  const target = face.lerp(upper, top).lerp(floor, body);
  const chestWidth = offer ? 1.172 : wave ? 1.091 : 0.55;
  const span = lerp(
    lerp(Math.min(0.332, q * 0.86), chestWidth, top),
    offer || wave ? 1.338 : 1.02,
    body,
  );
  let fit = Math.max(q, span / aspect);
  if (s.inspect) {
    const detail =
      s.inspect === "hem"
        ? bones.pelvis.getWorldPosition(vec()).add(vec(0, -0.055, 0.129))
        : stage.portrait.soles.getCenter(vec()).add(vec(0, 0.085, 0));
    if (s.inspect === "collar") {
      const pin = stage.scene.getObjectByName("Chrysanthemum").children[0];
      pin.getVertexPosition(0, detail).applyMatrix4(pin.matrixWorld);
      detail.add(vec(-0.068, 0.015, 0.022));
    }
    const pull = smoothstep(q, 0.59, scales.full);
    target.copy(detail).lerp(floor, pull);
    const shoes = s.inspect === "oxfords";
    const walk = motion === "Walk" || motion === "Stride";
    const stride = shoes && walk ? Math.abs(Math.sin(MathUtils.degToRad(s.yaw))) : 0;
    const ratio = shoes ? 1.32 + 0.99 * stride : s.inspect === "hem" ? 1.036 : 0.89;
    const pitch = shoes && walk ? Math.max(0, MathUtils.degToRad(s.pitch) - 0.21) : 0;
    fit = Math.max(q * (1 + pitch * (1 - pull)), lerp(q * ratio, 1.05, pull) / aspect);
  }
  const inset = Math.min(0.26, stage.uiInset || 0);
  fit /= 1 - inset;
  return { target, fit, focus, centreOffset: fit * inset * 0.5 };
}
