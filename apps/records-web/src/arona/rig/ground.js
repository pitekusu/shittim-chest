import * as T from "three";
import { sole } from "../tread.js";
import { haloShape } from "../halo.js";

const vec = (...args) => new T.Vector3(...args);
// Use the same curved sole that drives the IK support height. A toe
// stand and a heel strike put their shadows at opposite ends of the shoe.
const contacts = {};
for (const side of ["R", "L"]) {
  const s = side === "L" ? 1 : -1;
  contacts[side] = [0, 0.031, 0.092].flatMap((v) =>
    Array.from({ length: 48 }, (_, i) => {
      const [x, y, z] = sole(s, (i * Math.PI) / 24, v);
      return vec((x - 5.8 * s) * 0.01, (y - 8.1) * 0.01, (z + 0.55) * 0.01);
    }),
  );
}
function contact(matrix, side) {
  const centre = vec(),
    point = vec();
  let total = 0,
    lowest = Infinity;
  for (const p of contacts[side]) {
    point.copy(p).applyMatrix4(matrix);
    const w = Math.exp(-point.y / 0.0041);
    centre.addScaledVector(point, w);
    lowest = Math.min(lowest, point.y);
    total += w;
  }
  if (total > 0) centre.divideScalar(total);
  centre.y = 0.001;
  return { centre, energy: Math.exp(-Math.max(0, lowest - 0.002) * 30) };
}

const { center, origin, A, B, radius } = haloShape;
const haloCenter = center.clone().sub(origin).multiplyScalar(0.01);
const radiusA = A.clone().multiplyScalar(0.01 * radius);
const radiusB = B.clone().multiplyScalar(0.01 * radius);

// The same projected sole and halo drive both the standalone viewer
// and the small Three.js integration example.
export function shoreProjection(scene) {
  const bones = {
    Halo: scene.getObjectByName("Halo"),
    FootL: scene.getObjectByName("FootL"),
    FootR: scene.getObjectByName("FootR"),
  };
  const ring = scene.getObjectByName("HaloLight");
  return (camera, u) => {
    u.light.value = 1 - (ring?.morphTargetInfluences?.[0] ?? 0);
    const ndc = (w) => {
      w.project(camera);
      return new T.Vector2(0.5 + 0.5 * w.x, 0.5 + 0.5 * w.y);
    };
    const halo = (v) => ndc(bones.Halo.localToWorld(haloCenter.clone().add(v)));
    u.halo.value.copy(halo(vec()));
    u.axisA.value.copy(halo(radiusA)).sub(u.halo.value);
    u.axisB.value.copy(halo(radiusB)).sub(u.halo.value);
    u.axisA.value.multiplyScalar(u.light.value);
    u.axisB.value.multiplyScalar(u.light.value);
    const ground = vec();
    let n = 0;
    for (const side of ["L", "R"]) {
      const { centre, energy } = contact(bones["Foot" + side].matrixWorld, side);
      ground.addScaledVector(centre, energy);
      n += energy;
      u["foot" + side].value.copy(ndc(centre));
      u["energy" + side].value = energy;
    }
    u.floorOrigin.value.copy(ndc(ground.divideScalar(Math.max(0.01, n))));
  };
}
