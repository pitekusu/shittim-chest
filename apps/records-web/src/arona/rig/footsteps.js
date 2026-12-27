import { MathUtils, Quaternion, Vector3 } from "three";
import { kneecap, twoLinks } from "../kinematics.js";

const { smoothstep, lerp } = MathUtils;
// Ease both ends without driving the shoe too quickly across mid-step.
const settle = (t, a, b) => lerp(smoothstep(t, a, b), MathUtils.smootherstep(t, a, b), 0.39);
const limit = (a, b, width) => {
  const k = Math.max(0, width - Math.abs(a - b));
  return Math.min(a, b) - (k * k) / (4 * width);
};
function up(t, a, b) {
  const x = MathUtils.clamp((t - a) / (b - a), 0, 1);
  return (4 * x * (1 - x)) ** 3;
}
const world = (offset, q) => offset.clone().applyQuaternion(q).multiplyScalar(100);

// Read the destination ankles directly from the clip. The visible rig
// stays in its mixed pose. All distances below are in model-local cm.
function sampleFeet(hips, legs, clip, contact) {
  const read = (bone, key) => {
    const track = clip.tracks.find((t) => t.name === bone.name + "." + key);
    const channel = track?.createInterpolant();
    const value = bone[key].clone();
    return (t) => (channel ? value.fromArray(channel.evaluate(t)) : value);
  };
  const position = read(hips, "position"),
    attitude = read(hips, "quaternion");
  const feet = legs.map(({ thigh, shin, foot }) =>
    [thigh, shin, foot].map((b) => read(b, "quaternion")),
  );
  return (t) =>
    legs.map((leg, i) => {
      const q = attitude(t).clone(),
        p = position(t).clone().multiplyScalar(100);
      for (const [j, bone] of [leg.thigh, leg.shin, leg.foot].entries()) {
        p.add(world(bone.position, q));
        q.multiply(feet[i][j](t));
      }
      return contact(p, q.normalize(), leg.side);
    });
}

function solve(leg, hips, origin, { p, q }) {
  const { thigh, shin, foot, knee, hip, upper, lower } = leg;
  const start = hip.clone().add(origin);
  const a = hips.quaternion.clone().multiply(thigh.quaternion);
  const b = a.clone().multiply(shin.quaternion);
  const u = world(shin.position, a),
    v = world(foot.position, b);
  // Preserve the bend plane of the mixed pose even near full extension.
  const axis = u.clone().add(v).normalize();
  const pole = u.clone().addScaledVector(axis, -u.dot(axis)).normalize();
  pole.applyQuaternion(new Quaternion().setFromUnitVectors(axis, p.clone().sub(start).normalize()));
  const pivot = twoLinks(start, p, pole, upper, lower);
  const align = (dir, goal) =>
    new Quaternion().setFromUnitVectors(dir.normalize(), goal.normalize());
  a.premultiply(align(u, pivot.clone().sub(start)));
  b.premultiply(align(v, p.clone().sub(pivot)));
  thigh.quaternion.copy(hips.quaternion).invert().multiply(a);
  shin.quaternion.copy(a).invert().multiply(b);
  foot.quaternion.copy(b).invert().multiply(q);
  const cap = kneecap(shin.quaternion);
  knee.quaternion.copy(cap.rotation);
  knee.position.copy(shin.position).addScaledVector(cap.offset, 0.01);
}

// Ordinary gestures share two footprints. When changing stance, first
// put the free shoe down, transfer weight and only then lift the other.
// Capture actual contacts on interruption, including an unfinished step.
export function footsteps(scene, { supportHeight }) {
  function contact(p, q, side) {
    const lift = p.y - supportHeight(q, side);
    return { p, q, lift: lift > 0.002 ? lift : 0, side };
  }
  function stride(a, b, t, lift = 0) {
    const q = a.q.clone().slerp(b.q, t);
    const p = a.p.clone().lerp(b.p, t);
    p.y = supportHeight(q, a.side) + lerp(a.lift, b.lift, t) + lift;
    return { p, q };
  }

  const root = scene.getObjectByName("Root"),
    hips = scene.getObjectByName("Hips");
  const rest = root.position.clone(),
    samples = new Map();
  const legs = ["L", "R"].map((id) => {
    const part = (key) => scene.getObjectByName(key + id);
    const thigh = part("Thigh"),
      shin = part("Shin"),
      knee = part("Knee"),
      foot = part("Foot");
    return {
      side: id === "L" ? 1 : -1,
      thigh,
      shin,
      knee,
      foot,
      upper: 100 * shin.position.length(),
      lower: 100 * foot.position.length(),
    };
  });
  const channels = legs.flatMap(({ thigh, shin, foot, knee }) => [
    thigh.quaternion,
    shin.quaternion,
    foot.quaternion,
    knee.quaternion,
    knee.position,
  ]);
  channels.push(root.position);
  const saved = channels.map((c) => c.clone());
  let changed = false;
  return {
    clear() {
      if (changed) channels.forEach((c, i) => c.copy(saved[i]));
      changed = false;
    },
    plan(clip, time) {
      if (!samples.has(clip)) samples.set(clip, sampleFeet(hips, legs, clip, contact));
      const target = samples.get(clip);
      const shift = root.position.clone().sub(rest).multiplyScalar(100);
      const [left, right] = legs.map(({ thigh, shin, foot, side }) => {
        const p = hips.position.clone().multiplyScalar(100).add(shift);
        const q = hips.quaternion.clone();
        for (const bone of [thigh, shin, foot]) {
          p.add(world(bone.position, q));
          q.multiply(bone.quaternion);
        }
        return contact(p, q.normalize(), side);
      });
      const [endL, endR] = target(time);
      const step = Math.min(1, (left.p.distanceTo(endL.p) + 4 * left.q.angleTo(endL.q)) * 0.19);
      const tap = right.lift > 0 && endR.lift > 0;
      const reset =
        right.lift === 0 && endR.lift === 0
          ? Math.min(1, right.p.distanceTo(endR.p) * 0.19 + right.q.angleTo(endR.q))
          : 0;
      const start = tap ? 0.287 : right.lift > 0 ? 0.425 : 0.006;
      const finish = tap ? 0.713 : endR.lift > 0 || reset > 0.006 ? 0.575 : 0.994;
      const mid = stride(right, endR, 0.5);
      mid.lift = 0;
      mid.side = -1;
      return { target, shift, left, right, step, start, finish, tap, mid, reset };
    },
    apply(plan, time, t) {
      const { target, shift, left, right, step, start, finish, tap, mid, reset } = plan;
      const [a, b] = target(time),
        f = smoothstep(t, 0, 1);
      // Leave a short period with both soles down. The next shoe
      // starts moving only after the returning one has settled.
      const down = settle(t, 0, Math.max(0.001, start - 0.021));
      const away = settle(t, Math.min(0.999, finish + 0.021), 1);
      const l = stride(left, a, settle(t, start, finish), step * 1.72 * up(t, start, finish));
      let r;
      if (tap) r = t < start ? stride(right, mid, down) : stride(mid, b, away);
      else if (right.lift > 0) r = stride(right, b, down);
      else if (finish < 0.98) r = stride(right, b, away, reset * 1.37 * up(t, finish, 1));
      else r = stride(right, b, f);
      const feet = [l, r];
      const weight = step * up(t, Math.max(0, start - 0.29), Math.min(1, finish + 0.29));
      const origin = shift
        .clone()
        .multiplyScalar(1 - f)
        .addScaledVector(new Vector3(-2.38, 0, -1.17), weight);
      // Flex into the weight transfer before the extended leg would
      // reach its limit. A hard clamp here makes the knee snap straight.
      const transfer = 4 * f * (1 - f);
      origin.y = lerp(origin.y, -1.19, step * transfer);
      channels.forEach((c, i) => saved[i].copy(c));
      changed = true;
      // If a planted shoe would overextend a leg, lower the entire
      // skeleton, keeping both wrists and the prop in the same frame.
      for (const [i, leg] of legs.entries()) {
        leg.hip = world(leg.thigh.position, hips.quaternion).addScaledVector(hips.position, 100);
        const d = feet[i].p.clone().sub(leg.hip);
        const reach = leg.upper + leg.lower - 0.018;
        const h = Math.sqrt(
          Math.max(0, reach ** 2 - (d.x - origin.x) ** 2 - (d.z - origin.z) ** 2),
        );
        origin.y = limit(origin.y, d.y + h, 0.000001 + 0.87 * transfer);
      }
      root.position.copy(rest).addScaledVector(origin, 0.01);
      legs.forEach((leg, i) => solve(leg, hips, origin, feet[i]));
    },
  };
}
