import { sole as loafer, heel } from "./loafers.js";
import { abs, bell, cos, lerp, min, pow, section, sides, sin, smooth, tau } from "./atelier.js";

// Rounded cup sole. The outside wall, tread and animation contact samples
// use the same horizontal and vertical sections of the last.
export const lift = (z) => 0.562 * smooth(9.95, 15.37, z) + 0.17 * smooth(-4.8, -6.91, z);
const arch = (z) => 0.23 * bell(z, 2.1, 2.57);
const verge = [
  [0, -0.19, 0.052],
  [0.035, 0.108, 0.089],
  [0.108, 0.28, 0.36],
  [0.32, 0.348, 0.84],
  [0.65, 0.303, 1.82],
  [0.79, 0.241, 2.196],
  [0.89, 0.166, 2.421],
  [0.956, 0.053, 2.531],
  [1, -0.128, 2.537],
];
const bevel = (x, k) => Math.sign(x) * pow(abs(x), k);
const local = (s, x, y, z) => [s * (5.81 + 0.075 * (z + 0.51) + x), y, z];

// On the raised heel the midsole cups the counter. The upturned lip
// at the centre of the toe is visible in the front silhouette.
export function rim(t, z) {
  return 0.942 * smooth(5.973, -6.33, z) + 0.372 * bell(sin(t), 0, 0.145) * smooth(11.96, 14.26, z);
}
export function sole(s, t, v) {
  const [w, h] = section(verge, v);
  const toe = lerp(-6.48, 15.11, 0.5 + 0.5 * bevel(cos(t), 0.938));
  const width =
    4.35 + 0.53 * bell(toe, 8.91, 4.32) - 0.39 * bell(toe, 2.09, 3.24) * (0.9 - 0.34 * sin(t));
  const z = toe + w * cos(t);
  return local(
    s,
    (width + w) * bevel(sin(t), 0.728),
    h + lift(z) + arch(z) * (1 - v) + rim(t, z) * smooth(0.32, 0.98, v),
    z,
  );
}

// The loafer rests on a separate heel and forefoot. Project the same
// surfaces for the pose solver and for their shadows at the waterline.
export function tread(plana) {
  const surfaces = plana ? [loafer, heel] : [sole];
  const levels = plana
    ? [0, 0.033, 0.082, 0.158, 0.234]
    : [0, 0.009, 0.018, 0.035, 0.052, 0.074, 0.108, 0.182, 0.32];
  const tolerance = plana ? 0.077 : 0.067;
  const sample = (s, n, heights) =>
    surfaces.flatMap((surface) =>
      heights.flatMap((v) =>
        Array.from({ length: n }, (_, j) => {
          const [x, y, z] = surface(s, (tau * j) / n, v);
          return [x - 5.8 * s, y - 8.1, z + 0.55];
        }),
      ),
    );
  const bearing = new Map(sides.map((s) => [s, sample(s, plana ? 92 : 72, levels)]));
  return {
    contacts: (s) => sample(s, 48, [0, 0.031, 0.092]),
    supportHeight(q, s) {
      const { x, y, z, w } = q;
      const a = 2 * (x * y + w * z),
        b = 1 - 2 * (x * x + z * z),
        c = 2 * (y * z - w * x);
      let minY = 0;
      for (const point of bearing.get(s))
        minY = min(minY, a * point[0] + b * point[1] + c * point[2]);
      return tolerance - minY;
    },
  };
}
