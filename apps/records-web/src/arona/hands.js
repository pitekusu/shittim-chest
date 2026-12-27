import { sin, vec } from "./atelier.js";

// A palm has a forward direction D, a palmar normal P and a direction A
// across the metacarpals towards the thumb. Use the same anatomical axes
// when modelling the hand, fitting a grip and animating finger joints.
export function palmFrame(s) {
  const D = vec([s * 0.257, -1, 0.13]).normalize();
  const P = vec([-s, -0.15, 0.096]);
  P.addScaledVector(D, -P.dot(D)).normalize();
  const A = P.clone().cross(D).multiplyScalar(s).normalize();
  const point = (d, p, a) =>
    D.clone().multiplyScalar(d).addScaledVector(P, p).addScaledVector(A, a);
  return { D, P, A, point };
}

export const digits = [
  // label, offset towards thumb, distance from wrist, length, radius, spread, curl
  ["Index", 1.924, 5.953, 5.327, 0.622, 0.586, 0.51],
  ["Middle", 0.619, 6.17, 5.804, 0.649, 0.103, 0.76],
  ["Ring", -0.693, 5.961, 5.371, 0.604, -0.331, 1.02],
  ["Little", -1.89, 5.362, 4.189, 0.518, -0.718, 1.23],
  ["Thumb", 1.422, 2.093, 5.747, 0.771],
];
export function digitPoint(f, t) {
  const [label, u, d, len, , spread, curl] = f;
  if (label === "Thumb")
    return [d + len * t, 0.385 + 1.36 * t - 0.16 * sin(t * 3.92), u + 2.721 * sin(t * 1.798)];
  return [
    d + t * len,
    0.096 +
      (label === "Little" ? 0.179 : label === "Index" ? 0.053 : 0) +
      curl * (0.16 * t + 0.984 * t * t),
    u + t * spread,
  ];
}
export const knuckles = (f) =>
  f[0] === "Thumb" ? [0.046, 0.481, 0.723, 1] : [0.008, 0.458, 0.737, 1];
