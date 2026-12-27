import { AnimationMixer, LoopRepeat, MathUtils, Quaternion, Vector3 } from "three";
import { footsteps } from "./footsteps.js";

import { expressions, haloKeys, haloWeights, haloStyles } from "../expressions.js";
export { expressions } from "../expressions.js";
const curve = (x) => MathUtils.smoothstep(x, 0, 1);
const mix = MathUtils.lerp,
  ease = MathUtils.smoothstep;
const symbols = new Set(["Stars", "Twinkle", "Spun", "HideLash"]);
const eyeParts = new Set(["Eyes", "Eyeliner", "ComicEyes"]);
const haloParts = new Set(haloKeys);

// Close the eyelid once when switching between comic signs and pupils.
// Crossing two transparent symbols or letting a pupil float on a lash is
// particularly visible on the temple side. The brow keeps its own timing.
function transition(mesh, name, from, to, t, f) {
  if (haloParts.has(name)) {
    const ring = name === "HideRing";
    const a = ring ? 1 - from : from,
      b = ring ? 1 - to : to;
    const scale =
      a > 0 && b > 0 ? mix(a, b, f) : a > 0 ? a * (1 - ease(t, 0, 0.49)) : b * ease(t, 0.49, 1);
    return ring ? 1 - scale : scale;
  }
  if (t < 1 && eyeParts.has(mesh) && name !== "Knit" && name !== "Slant") {
    // Switch the whole mark on the closed frame. Shrinking it towards
    // the bridge would leave the face blank for several rendered frames.
    if (mesh === "ComicEyes" || name === "HideLash") return t < 0.392 ? from : t > 0.601 ? to : 0;
    const closed = name === "Blink" ? 1 : 0;
    return t < 0.5 ? mix(from, closed, ease(t, 0, 0.429)) : mix(closed, to, ease(t, 0.521, 1));
  }
  return mix(from, to, f);
}

// During a switch to or from the still pose, the arms must swing
// around the skirt on their way to the parasol behind the waist.
// Angles are in the model frame, so orbiting never changes the motion.
function release(scene) {
  const staff = scene.getObjectByName("ParasolRig");
  const pivot = staff.position.clone(),
    hips = scene.getObjectByName("Hips");
  const arms = [-1, 1].map((side) => {
    const bone = (name) => scene.getObjectByName(name + (side < 0 ? "R" : "L"));
    const arm = bone("UpperArm");
    const stops = [
      ["Hand", 0.037],
      ["IndexBase", 0.023],
      ["ThumbTip", 0.022],
      ["IndexTip", 0.022],
      ["MiddleTip", 0.022],
      ["RingTip", 0.022],
      ["LittleTip", 0.019],
    ].map(([key, r]) => [bone(key), r]);
    return { arm, side, stops, rest: arm.quaternion.clone() };
  });
  const z = new Vector3(),
    axis = new Vector3(),
    parent = new Quaternion(),
    turn = new Quaternion();
  const shoulder = new Vector3(),
    probe = new Vector3();
  // A relaxed hand needs less clearance than a fist returning from the
  // chest. Solve the sideways angle at the shoulder in pelvis space.
  function travel({ arm, stops, side }, amount, carrying) {
    hips.worldToLocal(arm.getWorldPosition(shoulder));
    let angle = 0.251 * carrying;
    for (const [joint, r] of stops) {
      hips.worldToLocal(joint.getWorldPosition(probe));
      if (probe.y > 0.167) continue;
      const drop = MathUtils.clamp((0.127 - probe.y) / 0.235, 0, 1);
      const width = 0.116 + 0.136 * drop + r;
      const depth = 0.098 + 0.117 * drop + r;
      const z = (probe.z - 0.019 * drop) / depth;
      if (Math.abs(z) > 1) continue;
      const reach = width * Math.sqrt(1 - z * z) - side * shoulder.x;
      const x = side * (probe.x - shoulder.x),
        y = shoulder.y - probe.y;
      const target = Math.asin(MathUtils.clamp(reach / Math.hypot(x, y), -1, 1)) - Math.atan2(x, y);
      if (target > angle) angle = target;
    }
    return Math.min(angle, amount * 1.018);
  }
  let changed = false;
  return {
    clear() {
      if (!changed) return;
      for (const { arm, rest } of arms) arm.quaternion.copy(rest);
      staff.position.copy(pivot);
      changed = false;
    },
    apply(w, idle) {
      const arc = 4 * w * (1 - w);
      // In Idle the hands rest outside the skirt. Other motions bring
      // them to the front. Follow the same rounded hem in either direction.
      const swing = 4 * idle * Math.max(0, 1 - w - idle);
      if (arc <= 0 && swing <= 0) return;
      z.set(0, 0, 1).applyQuaternion(hips.getWorldQuaternion(parent));
      for (const limb of arms) {
        const { arm, side, rest } = limb;
        rest.copy(arm.quaternion);
        axis.copy(z).applyQuaternion(arm.parent.getWorldQuaternion(parent).invert());
        turn.setFromAxisAngle(axis, side * travel(limb, arc + swing, arc));
        arm.quaternion.premultiply(turn);
      }
      // Retract the shrinking prop behind the body.
      pivot.copy(staff.position);
      if (arc > 0) {
        staff.position.z -= (1 - w) * 0.267;
        staff.position.y -= (1 - w) * 0.116;
      }
      changed = true;
    },
  };
}

export class Player {
  constructor(gltf) {
    this.scene = gltf.scene;
    this.mixer = new AnimationMixer(this.scene);
    this.release = release(this.scene);
    this.ground = footsteps(this.scene);
    this.clips = gltf.animations;
    this.idleIndex = this.clips.findIndex((c) => c.name === "Idle");
    this.actions = gltf.animations.map((c) =>
      this.mixer.clipAction(c).setLoop(LoopRepeat, Infinity),
    );
    this.index = 0;
    this.faces = this.scene.children.filter((m) => m.morphTargetDictionary);
    this.channels = this.faces.map((m) => Object.entries(m.morphTargetDictionary));
    this.tints = new Map(
      this.faces
        .filter((m) => m.name === "Shadow" || m.name === "Flush")
        .map((m) => [m, m.material.opacity]),
    );
    this.clean = this.faces.map((m) => [...m.morphTargetInfluences]);
    this.hasOverride = false;
    this.expression = 0;
    this.halo = null;
    this.haloMask = null;
    this.speed = 1;
    this.playing = true;
    this.total = 0;
    this.active = null;
    this.go(0, true, 0.38);
  }
  get duration() {
    return this.clips[this.index].duration;
  }
  get time() {
    return this.actions[this.index].time;
  }
  // A manual expression is a temporary layer over the mixer's output.
  // Undo it before stop() restores the bind values. Three.js can skip
  // writing an unchanged track, including an entire all-zero eyelid.
  restoreMix() {
    this.ground.clear();
    this.release.clear();
    if (!this.hasOverride) return;
    this.faces.forEach((m, i) => {
      const clean = this.clean[i];
      for (let j = 0; j < clean.length; j++) m.morphTargetInfluences[j] = clean[j];
    });
    this.hasOverride = false;
  }
  go(index, instant = false, t) {
    const action = this.actions[index];
    if (!action) throw Error("Unknown animation");
    const moving = !instant && this.active && this.index !== index;
    // Reversing a fade keeps the outgoing action's phase. Resetting it
    // while it is still visible makes the head and arms jump a frame.
    if (t === undefined) t = moving && action.isScheduled() ? action.time : 0;
    const plan = moving ? this.ground.plan(this.clips[index], t) : null;
    this.restoreMix();
    if (moving) {
      const portrait = index === 0 || this.index === 0;
      const idle = index === this.idleIndex || this.index === this.idleIndex;
      this.fade = {
        initial: this.actions.map((a) => (a.isScheduled() ? a.getEffectiveWeight() : 0)),
        time: 0,
        plan,
        length: plan.tap
          ? 0.76
          : portrait
            ? 0.64
            : idle || plan.step > 0.35 || plan.reset > 0.35
              ? 0.556
              : 0.364,
      };
    } else {
      this.fade = null;
      for (const a of this.actions) if (a !== action) a.stop();
    }
    this.index = index;
    this.active = action;
    action
      .reset()
      .setEffectiveWeight(this.fade ? this.fade.initial[index] : 1)
      .play();
    action.time = t;
    this.update(0);
  }
  seek(t) {
    if (this.fade) this.go(this.index, true, t);
    this.active.time = MathUtils.clamp(t, 0, this.duration);
    this.update(0);
  }
  get changing() {
    return !!(this.fade || this.override || this.haloFade);
  }
  get haloId() {
    return this.halo || expressions[this.expression].halo;
  }
  express(index, instant = false, halo = null) {
    const next = expressions[index];
    if (!next) throw Error("Unknown expression");
    if (halo !== null && !haloStyles.some((item) => item.id === halo)) throw Error("Unknown halo");
    const changed = this.expression !== index;
    const blink =
      changed &&
      (this.faces.some((m, i) =>
        this.channels[i].some(([key, j]) => symbols.has(key) && m.morphTargetInfluences[j] > 0.001),
      ) ||
        Object.keys(next.weights || {}).some((key) => symbols.has(key)));
    if (instant) this.override = null;
    else if (changed)
      this.override = {
        time: 0,
        blink,
        initial: this.faces.map((m) => {
          if (this.tints.has(m))
            return [(m.morphTargetInfluences[0] * m.material.opacity) / this.tints.get(m)];
          return [...m.morphTargetInfluences];
        }),
      };
    this.expression = index;
    this.setHalo(halo, instant);
  }
  setHalo(halo, instant = false) {
    if (halo !== null && !haloStyles.some((item) => item.id === halo)) throw Error("Unknown halo");
    this.halo = halo;
    this.haloMask = halo ? haloWeights(halo) : null;
    // Keep the halo clock independent: changing only the ring must not
    // interrupt a blink or restart a closing mouth.
    const initial = {};
    this.faces.forEach((m, i) => {
      for (const [key, j] of this.channels[i])
        if (haloParts.has(key)) initial[key] = m.morphTargetInfluences[j];
    });
    const target = haloWeights(this.haloId);
    this.haloFade =
      instant || haloKeys.every((k) => initial[k] === (target[k] || 0))
        ? null
        : { initial, time: 0 };
    this.update(0);
  }
  update(dt) {
    const delta = this.playing ? dt * this.speed : 0;
    this.total += delta;
    this.restoreMix();
    if (this.fade) {
      const f = this.fade;
      f.time += dt;
      const a = curve(f.time / f.length);
      this.actions.forEach((action, i) => {
        if (i === this.index || f.initial[i])
          action.setEffectiveWeight((1 - a) * f.initial[i] + (i === this.index ? a : 0));
        if (a === 1 && action !== this.active) action.stop();
      });
      if (a === 1) this.fade = null;
    }
    this.mixer.update(delta);
    if (this.fade) {
      const weight = (i) =>
        this.actions[i]?.isScheduled() ? this.actions[i].getEffectiveWeight() : 0;
      this.release.apply(weight(0), weight(this.idleIndex));
      this.ground.apply(this.fade.plan, this.time, this.fade.time / this.fade.length);
    }
    const forced = expressions[this.expression].weights;
    if (this.override) this.override.time += dt;
    const t = this.override ? Math.min(1, this.override.time / 0.239) : 1;
    const blend = curve(t);
    if (this.haloFade) this.haloFade.time += dt;
    const ht = this.haloFade ? Math.min(1, this.haloFade.time / 0.232) : 1;
    this.hasOverride = !!forced || !!this.override || !!this.haloMask || !!this.haloFade;
    if (this.hasOverride)
      this.faces.forEach((m, i) => {
        const copy = this.clean[i];
        for (const [name, j] of this.channels[i]) {
          copy[j] = m.morphTargetInfluences[j];
          const mask = this.haloMask && haloParts.has(name) ? this.haloMask : forced;
          const target = mask ? mask[name] || 0 : copy[j];
          let weight = target;
          if (haloParts.has(name)) {
            if (this.haloFade)
              weight = transition(m.name, name, this.haloFade.initial[name], target, ht, curve(ht));
          } else if (this.override) {
            const from = this.override.initial[i][j];
            weight = this.override.blink
              ? transition(m.name, name, from, target, t, blend)
              : mix(from, target, blend);
          }
          // These washes follow the entire cheek. Fade the pigment instead
          // of moving a small disc across the nose when the expression changes.
          if (this.tints.has(m)) {
            m.material.opacity = this.tints.get(m) * (weight > 0 ? weight : 1);
            weight = weight > 0 ? 1 : 0;
          }
          m.morphTargetInfluences[j] = weight;
        }
      });
    if (ht === 1) this.haloFade = null;
    if (blend === 1) this.override = null;
    this.scene.updateMatrixWorld(true);
  }
  dispose() {
    this.restoreMix();
    for (const [mesh, opacity] of this.tints) mesh.material.opacity = opacity;
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.scene);
  }
}
