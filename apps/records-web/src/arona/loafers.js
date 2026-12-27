import { bell, cos, PI, section, sin, smooth } from "./atelier.js";

// Shoe construction in cm, with the same ankle datum as the two-bone IK.
// The last has a flatter medial edge, a tucked waist and a round toe.
const local = (s, x, y, z) => [s * (5.774 + 0.026 * (z + 0.43) + x), y, z];
function last(t) {
  const a = sin(t),
    b = cos(t),
    z = 4.58 + 10.39 * b;
  const width = 3.636 + 0.257 * bell(z, 8.68, 3.746) - (0.618 - 0.269 * a) * bell(z, 1.626, 3.972);
  const round = 1 + (0.604 + 0.168 * b) * b * b + 0.276 * b ** 6;
  const shift = -0.281 * smooth(10.182, 15.19, z) + 0.164 * bell(z, 0.945, 3.537);
  return [width * a * round + shift, z];
}
// The heel is a separate, slightly tapered stack. Its straight breast
// meets the curved underside of the shank at the *top* of the block.
const block = [
  [0, 0, 0.796],
  [0.12, 1.591, 0.796],
  [0.209, 2.576, 0.742],
  [0.268, 2.917, 0.512],
  [0.352, 2.997, -0.229],
  [0.482, 2.937, -1.646],
  [0.634, 2.706, -3.284],
  [0.764, 2.224, -4.473],
  [0.875, 1.378, -5.229],
  [1, 0, -5.532],
];
const heelBevel = [
  [0, -0.213, 0.055],
  [0.078, -0.112, 0.109],
  [0.197, -0.073, 0.248],
  [0.247, -0.094, 0.302],
  [0.291, -0.067, 0.356],
  [0.836, -0.008, 1.263],
  [0.936, 0.016, 1.385],
  [1, -0.049, 1.487],
];
export function heel(s, t, v) {
  const [w, h] = section(heelBevel, v);
  const k = Math.acos(cos(t)) / PI;
  const [x, z] = section(block, k);
  return local(
    s,
    Math.sign(sin(t)) * (x + w * sin(PI * k)) + 0.277 * smooth(-3, 0.761, z),
    h,
    z + w * cos(PI * k),
  );
}
const bevel = [
  [0, -0.129, 0.055],
  [0.059, -0.024, 0.084],
  [0.146, 0.093, 0.175],
  [0.238, 0.119, 0.28],
  [0.545, 0.142, 0.575],
  [0.642, 0.113, 0.694],
  [0.694, 0.054, 0.744],
  [0.743, 0.083, 0.796],
  [0.838, 0.13, 0.897],
  [0.924, 0.096, 0.971],
  [1, -0.133, 1.04],
];
const arch = (z) => 1.369 * smooth(7.72, 0.78, z);
const spring = (z) => 0.294 * smooth(10.61, 15.134, z) + 0.054 * smooth(-4.35, -5.931, z);
export function sole(s, t, v) {
  const [w, h] = section(bevel, v),
    [i, j] = last(t);
  const z = j + w * cos(t);
  const y = h + arch(z) + spring(z) + 0.104 * smooth(7.12, -2.21, z) * v;
  return local(s, i + w * sin(t), y, z);
}
