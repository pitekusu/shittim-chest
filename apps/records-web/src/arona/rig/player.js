import { AnimationMixer, LoopRepeat, MathUtils, Quaternion, Vector3 } from "three";
import { footsteps } from "./footsteps.js";
import { liveCloth } from "./plana-cloth.js";

import { palette } from "../expressions.js";
const curve = (x) => MathUtils.smoothstep(x, 0, 1);
const mix = MathUtils.lerp,
  ease = MathUtils.smoothstep;
const symbols = new Set(["Stars", "Twinkle", "Spun", "HideLash"]);
const eyeParts = new Set(["Eyes", "Eyeliner", "ComicEyes"]);

function transitionHalo(name, from, to, t, f) {
  const ring = name === "HideRing";
  const a = ring ? 1 - from : from,
    b = ring ? 1 - to : to;
  const scale =
    a > 0 && b > 0 ? mix(a, b, f) : a > 0 ? a * (1 - ease(t, 0, 0.49)) : b * ease(t, 0.49, 1);
  return ring ? 1 - scale : scale;
}

// Close the eyelid once when switching between comic signs and pupils.
// Crossing two transparent symbols or letting a pupil float on a lash is
// particularly visible on the temple side. The brow keeps its own timing.
function transition(mesh, name, from, to, t, f) {
  if (t < 1 && eyeParts.has(mesh) && name !== "Knit" && name !== "Slant") {
    // Switch the whole mark on the closed frame. Shrinking it towards
    // the bridge would leave the face blank for several rendered frames.
    if (mesh === "ComicEyes" || name === "HideLash") return t < 0.392 ? from : t > 0.601 ? to : 0;
    const closed = name === "Blink" ? 1 : 0;
    return t < 0.5 ? mix(from, closed, ease(t, 0, 0.429)) : mix(closed, to, ease(t, 0.521, 1));
  }
  return mix(from, to, f);
}

// The parasol retracts behind Arona's skirt. Plana holds hers across
// the front, so keep both hands on it until the prop fades out.
function release(scene, plana) {
  const staff = scene.getObjectByName("ParasolRig");
  const pivot = staff.position.clone();
  const hips = scene.getObjectByName("Hips");
  const prop = plana
    ? ["Parasol", "ParasolContour"]
        .map((k) => scene.getObjectByName(k))
        .filter(Boolean)
        .map((mesh) => mesh.material)
    : [];
  let opacity = plana ? 1 : 0;
  const cover = (value) => {
    if (!plana || value === opacity) return;
    opacity = value;
    for (const m of prop) {
      m.visible = value > 0;
      m.opacity = value;
      const blend = value > 0 && value < 1;
      if (m.transparent !== blend) {
        m.transparent = blend;
        m.forceSinglePass = true;
        m.needsUpdate = true;
      }
    }
  };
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
    const base = { arm, side, stops, rest: arm.quaternion.clone() };
    if (!plana) return base;
    const cuff = bone("Cuff"),
      lapel = bone("Lapels"),
      fold = bone("CuffFold");
    return {
      ...base,
      cuff,
      lapel,
      fold,
      thumb: bone("ThumbMid"),
      wrist: bone("Hand"),
      rear: fold.position.clone(),
      sleeve: cuff.position.clone(),
      flap: lapel.position.clone(),
    };
  });
  const z = new Vector3(),
    axis = new Vector3(),
    parent = new Quaternion(),
    turn = new Quaternion();
  const shoulder = new Vector3(),
    probe = new Vector3(),
    forward = new Vector3();
  // As the hands roll out of the two grips, the thumb describes an arc
  // inside each cuff. Follow its radial displacement until the wrist
  // untwists, without forcing the forearm into the same rotation.
  function fit({ side, thumb, cuff, lapel, fold, wrist }, arc, swing) {
    const lifted = ease(cuff.getWorldPosition(probe).y, 0.806, 1.08);
    forward.set(0.41 * side, -0.912, 0.16).normalize();
    cuff.worldToLocal(thumb.getWorldPosition(probe));
    // Follow the radius swept by the thumb. A constant correction here
    // would push the wrist through the rear seam on the way to Idle.
    probe.addScaledVector(forward, -forward.dot(probe));
    const room = (side > 0 ? 0.0092 : 0.0078) + 0.0327 * ease(probe.length(), 0.042, 0.063);
    probe.normalize().multiplyScalar(room);
    probe.addScaledVector(forward, -0.0073 - 0.0186 * lifted).applyQuaternion(cuff.quaternion);
    cuff.position.addScaledVector(probe, arc);
    // The thumb and wrist travel on opposite sides of the cylindrical
    // opening. Widen only the gathered rear half during that overlap.
    cuff.worldToLocal(wrist.getWorldPosition(probe)).sub(fold.position);
    probe.addScaledVector(forward, -probe.dot(forward));
    const pressure = probe.length() - 0.024;
    if (pressure > 0)
      fold.position.addScaledVector(probe.normalize(), pressure * ease(pressure, 0, 0.006) * arc);
    lapel.position.y += 0.0112 * (arc + swing);
    lapel.position.z += 0.0036 * (arc + swing);
  }
  // A relaxed hand needs less clearance than a fist returning from the
  // chest. Solve the sideways angle at the shoulder in pelvis space.
  function travel({ arm, stops, side }, amount, carrying) {
    hips.worldToLocal(arm.getWorldPosition(shoulder));
    let angle = (plana ? 0.265 : 0.251) * carrying;
    for (const [joint, r] of stops) {
      hips.worldToLocal(joint.getWorldPosition(probe));
      if (probe.y > 0.167) continue;
      const drop = MathUtils.clamp((0.127 - probe.y) / 0.235, 0, 1);
      const width = (plana ? 0.113 + 0.083 * drop : 0.116 + 0.136 * drop) + r;
      const depth = (plana ? 0.092 + 0.061 * drop : 0.098 + 0.117 * drop) + r;
      const z = (probe.z + (plana ? 0.006 : -0.019) * drop) / depth;
      if (Math.abs(z) > 1) continue;
      const reach = width * Math.sqrt(1 - z * z) - side * shoulder.x;
      const x = side * (probe.x - shoulder.x),
        y = shoulder.y - probe.y;
      const target = Math.asin(MathUtils.clamp(reach / Math.hypot(x, y), -1, 1)) - Math.atan2(x, y);
      if (target > angle) angle = target;
    }
    return Math.min(angle, amount * (plana ? 0.272 : 1.018));
  }
  let changed = false;
  return {
    cover,
    get opacity() {
      return opacity;
    },
    clear() {
      if (!changed) return;
      for (const { arm, rest, cuff, sleeve, lapel, flap, fold, rear } of arms) {
        arm.quaternion.copy(rest);
        if (!plana) continue;
        cuff.position.copy(sleeve);
        fold.position.copy(rear);
        lapel.position.copy(flap);
      }
      if (!plana) staff.position.copy(pivot);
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
        if (plana) {
          limb.sleeve.copy(limb.cuff.position);
          limb.rear.copy(limb.fold.position);
          limb.flap.copy(limb.lapel.position);
          fit(limb, arc, swing);
        }
        axis.copy(z).applyQuaternion(arm.parent.getWorldQuaternion(parent).invert());
        turn.setFromAxisAngle(axis, side * travel(limb, arc + swing, arc));
        arm.quaternion.premultiply(turn);
      }
      if (!plana) {
        pivot.copy(staff.position);
        if (arc > 0) {
          staff.position.z -= (1 - w) * 0.267;
          staff.position.y -= (1 - w) * 0.116;
        }
      }
      changed = true;
    },
  };
}

export class Player {
  constructor(gltf, shoes, plana) {
    this.plana = plana;
    this.palette = palette(gltf.scene);
    this.scene = gltf.scene;
    this.mixer = new AnimationMixer(this.scene);
    this.release = release(this.scene, plana);
    this.ground = footsteps(this.scene, shoes);
    this.cloth = plana ? liveCloth(this.scene) : null;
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
    this.expression = this.palette.find("Auto");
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
      const initial = this.actions.map((a) => (a.isScheduled() ? a.getEffectiveWeight() : 0));
      const carried = this.release.opacity;
      // Reserve a brief interval for the prop, without mixing the two
      // scales on screen. A reversal can begin at any intermediate alpha.
      const start = index !== 0 && carried > 0 ? 0.153 * carried : 0;
      const end = this.plana && index === 0 && initial[0] < 1 ? 0.153 : 0;
      const length = plan.tap
        ? 0.76
        : portrait
          ? this.plana
            ? 0.576
            : 0.64
          : idle || plan.step > 0.35 || plan.reset > 0.35
            ? 0.556
            : 0.364;
      this.fade = { initial, time: 0, plan, start, end, carried, length };
    } else {
      this.fade = null;
      this.cloth?.reset();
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
    if (this.fade) return this.go(this.index, true, MathUtils.clamp(t, 0, this.duration));
    this.active.time = MathUtils.clamp(t, 0, this.duration);
    this.cloth?.reset();
    this.update(0);
  }
  get changing() {
    return !!(this.fade || this.override || this.haloFade);
  }
  get haloId() {
    return this.halo || this.expression.halo;
  }
  express(id, instant = false, halo = null) {
    const next = this.palette.find(id);
    const changed = this.expression !== next;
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
    this.expression = next;
    this.setHalo(halo, instant);
  }
  setHalo(halo, instant = false) {
    this.halo = halo;
    this.haloMask = halo ? this.palette.haloWeights(halo) : null;
    // Keep the halo clock independent: changing only the ring must not
    // interrupt a blink or restart a closing mouth.
    const initial = {};
    this.faces.forEach((m, i) => {
      for (const [key, j] of this.channels[i])
        if (this.palette.keys.has(key)) initial[key] = m.morphTargetInfluences[j];
    });
    const target = this.palette.haloWeights(this.haloId);
    this.haloFade =
      instant || [...this.palette.keys].every((k) => initial[k] === (target[k] || 0))
        ? null
        : { initial, time: 0 };
    this.update(0);
  }
  update(dt) {
    const delta = this.playing ? dt * this.speed : 0;
    const clothTime = this.fade ? Math.max(delta, dt) : delta;
    this.total += delta;
    this.restoreMix();
    let progress = 1;
    if (this.fade) {
      const f = this.fade;
      const end = f.length + f.start,
        done = end + f.end;
      f.time += dt;
      progress = MathUtils.clamp((f.time - f.start) / f.length, 0, 1);
      const a = curve(progress);
      this.actions.forEach((action, i) => {
        if (i === this.index || f.initial[i])
          action.setEffectiveWeight((1 - a) * f.initial[i] + (i === this.index ? a : 0));
        if (a === 1 && action !== this.active && action.isScheduled()) action.stop();
      });
      if (this.index === 0)
        this.release.cover(mix(f.carried, 1, ease(f.time, f.end ? end : 0, done)));
      else this.release.cover(f.start ? f.carried * (1 - ease(f.time, 0, f.start)) : 0);
      if (f.time >= done) this.fade = null;
    } else this.release.cover(this.index === 0 ? 1 : 0);
    this.mixer.update(delta);
    if (this.fade) {
      const weight = (i) =>
        this.actions[i]?.isScheduled() ? this.actions[i].getEffectiveWeight() : 0;
      this.release.apply(weight(0), weight(this.idleIndex));
      this.ground.apply(this.fade.plan, this.time, progress);
    }
    const forced = this.expression.weights;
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
          const mask = this.haloMask && this.palette.keys.has(name) ? this.haloMask : forced;
          const target = mask ? mask[name] || 0 : copy[j];
          let weight = target;
          if (this.palette.keys.has(name)) {
            if (this.haloFade)
              weight = transitionHalo(name, this.haloFade.initial[name], target, ht, curve(ht));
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
    this.cloth?.update(clothTime);
    this.scene.updateMatrixWorld(true);
  }
  dispose() {
    this.restoreMix();
    for (const [mesh, opacity] of this.tints) mesh.material.opacity = opacity;
    this.release.cover(1);
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.scene);
  }
}
