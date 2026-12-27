import { Quaternion } from "three";
import { clamp, vec } from "./atelier.js";

// A deterministic two-link solver. The pole is in world space and is
// independent of the end joint orientation (toes and palms can turn freely).
export function twoLinks(A, B, pole, l1, l2) {
  const dir = B.clone().sub(A);
  const distance = clamp(dir.length(), Math.abs(l1 - l2) + 0.001, l1 + l2 - 0.001);
  dir.normalize();
  const bend = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize();
  const along = (distance * distance + l1 * l1 - l2 * l2) / (2 * distance);
  const out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  return A.clone().addScaledVector(dir, along).addScaledVector(bend, out);
}

// The same half-angle deform bone shapes the kneecap in the exported
// animation and in the small steps between two clips. Values are in cm.
export function kneecap(shin) {
  const rotation = new Quaternion().slerp(shin, 0.5);
  const flex = 1 - Math.abs(shin.w);
  const offset = vec([0, 0.623 * flex, 0.579 * flex]).applyQuaternion(rotation);
  return { rotation, offset };
}
