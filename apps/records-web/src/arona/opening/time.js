import { Vector3, MathUtils } from "three";
export const D = Math.PI / 180,
  pi = Math.PI,
  tau = 2 * pi;
export const { sin, cos } = Math;
export const V = (...p) => new Vector3(...p);
export const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const lerp = MathUtils.lerp;
export const linear = (x, a, b) => clamp((x - a) / (b - a));
export function ramp(x, a, b) {
  const k = linear(x, a, b);
  return k * k * (3 - 2 * k);
}
export const bell = (x, peak, w) => Math.exp(-(((x - peak) / w) ** 2));
export const hold = (x, a, b, c, d) => ramp(x, a, b) * ramp(x, d, c);
export const easeOut = (t) => 1 - (1 - clamp(t)) ** 3;
export const spotlight = (t) => hold(t, 6.52, 6.81, 7.43, 7.786);
