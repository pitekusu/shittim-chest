import { Vector3 } from "three";

export const vec = ([x, y, z]) => new Vector3(x, y, z);
export const sides = [-1, 1];
export const { sin, cos, abs, pow, PI, exp, max, min } = Math;
export const tau = 2 * PI;
export const clamp = (x, a = 0, b = 1) => min(b, max(a, x));
export const lerp = (x, y, t) => x + (y - x) * t;
export const remap = (a, b, x) => clamp((x - a) / (b - a));
export function smooth(a, b, x) {
  const v = remap(a, b, x);
  return v * v * (3 - 2 * v);
}
export const bell = (x, m, w) => exp(-(((x - m) / w) ** 2));
/** Non-uniform Hermite profile for cross-sections with explicit elevations. */
export function section(path, y) {
  let i = 0;
  while (i < path.length - 2 && y > path[i + 1][0]) i++;
  const a = path[max(0, i - 1)],
    b = path[i],
    c = path[i + 1],
    d = path[min(path.length - 1, i + 2)];
  const h = c[0] - b[0],
    t = clamp((y - b[0]) / h);
  return b.slice(1).map((x, j) => {
    const k = j + 1;
    const before = (c[k] - a[k]) / (c[0] - a[0]),
      after = (d[k] - b[k]) / (d[0] - b[0]);
    return lerp(x, c[k], t * t * (3 - 2 * t)) + h * t * (1 - t) * ((1 - t) * before - t * after);
  });
}
