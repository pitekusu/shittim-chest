import { MathUtils } from "three";
import { studyLimit } from "./rig/stage.js";

const { clamp, lerp, smoothstep } = MathUtils;
const base = {
  x: 0,
  y: 0,
  inspect: "",
  skirt: false,
  hand: "",
  tips: false,
  parasol: "",
};
const onDetail = (s) => s.inspect || s.skirt || s.hand || s.parasol;
const standard = ["full", "waist", "head"];

function preset(name, stage) {
  const { scales, plana, parasolViews } = stage;
  const scale = scales[name];
  if (standard.includes(name)) return { ...base, scale };
  if (stage.portrait) {
    const [yaw, pitch] = name === "collar" ? [12, 2.8] : name === "hem" ? [9, 0] : [-24, 14];
    return { ...base, inspect: name, scale, yaw, pitch };
  }
  if (name === "rear") {
    const offset = plana ? {} : { x: 0.006, y: 0.007 };
    return { ...base, ...offset, inspect: name, yaw: -180, pitch: 0, scale };
  }
  if (["inspect", "temple", "eyes", "band"].includes(name)) {
    const band = name === "band";
    return { ...base, inspect: name, yaw: band ? -21 : 0, pitch: band ? 15 : 0, scale };
  }
  if (["skirt", "knees", "shoes"].includes(name)) {
    if (name === "shoes")
      return { ...base, skirt: name, scale, yaw: plana ? -26 : -27, pitch: plana ? 15.5 : 10 };
    return {
      ...base,
      skirt: name,
      scale,
      yaw: name === "knees" ? (plana ? -17 : 80) : -10,
      pitch: 2.11,
    };
  }
  if (Object.hasOwn(parasolViews, name)) {
    const { yaw, pitch, scale } = parasolViews[name];
    return { ...base, parasol: name, yaw, pitch, scale };
  }
  const [hand, detail] = name.split("-");
  const tips = detail === "tips";
  return {
    ...base,
    hand,
    tips,
    y: tips ? -0.006 : 0.005,
    scale: tips ? 0.089 : scales.hands,
    yaw: tips ? (hand === "R" ? 173 : -173) : detail === "back" ? 180 : 0,
    pitch: tips ? 13 : 6,
  };
}

// Only the canvas handles gestures, so the document, menus and sliders
// keep their normal scroll, focus and keyboard behaviour.
export function controls(canvas, stage, signal, cue, manual, resetView) {
  const s = stage.state;
  const active = new Map();
  const on = (type, listener) =>
    canvas.addEventListener(type, listener, { signal, passive: false });
  let animation;
  const stop = () => {
    animation = null;
    if (s.auto) {
      s.auto = false;
      manual();
    }
  };
  const limits = { eyes: [0.063, 0.407], band: [0.082, 0.601], temple: [0.084, 0.452] };
  function zoom(factor) {
    animation = null;
    const [min, max] = s.parasol
      ? [0.042, 1.34]
      : s.hand
        ? [0.041, 0.25]
        : (limits[s.inspect] ?? [stage.plana && s.skirt === "shoes" ? 0.085 : 0.178, 2.482]);
    s.scale = clamp(s.scale * factor, min, max);
    if (
      (s.inspect &&
        !(stage.plana && s.inspect === "rear") &&
        s.scale >= (stage.portrait ? stage.scales.full : studyLimit)) ||
      (s.skirt && s.scale >= stage.scales.full)
    ) {
      s.inspect = "";
      s.skirt = false;
    }
    if (!onDetail(s)) resetView();
    cue();
  }
  function turn(x, y) {
    stop();
    s.yaw -= x;
    const free = s.hand || (s.parasol && s.parasol !== "hold");
    s.pitch = free ? clamp(s.pitch + y, -61, 61) : clamp(s.pitch + y, -2.5, 46);
    cue();
  }
  function pan(dx, dy) {
    stop();
    const step = (stage.viewHeight || s.scale) / Math.max(1, canvas.clientHeight);
    s.x = clamp(s.x - dx * step, s.hand ? -0.104 : -0.731, s.hand ? 0.104 : 0.731);
    s.y = clamp(s.y + dy * step, s.hand ? -0.125 : -0.966, s.hand ? 0.125 : 0.745);
    cue();
  }
  function pair() {
    const [a, b] = active.values();
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  }

  on("pointerdown", (event) => {
    if (!stage.player || active.size >= 2) return;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    active.set(event.pointerId, { x: event.clientX, y: event.clientY });
  });
  on("pointermove", (event) => {
    const prev = active.get(event.pointerId);
    if (!prev) return;
    const before = active.size === 2 ? pair() : null;
    const x = event.clientX,
      y = event.clientY;
    active.set(event.pointerId, { x, y });
    if (before) {
      const next = pair();
      zoom(before.d / next.d);
      pan(next.x - before.x, next.y - before.y);
    } else if (event.shiftKey || event.buttons & 6) pan(x - prev.x, y - prev.y);
    else turn((x - prev.x) * 0.38, (y - prev.y) * 0.29);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
    on(type, (e) => active.delete(e.pointerId));
  on("contextmenu", (event) => event.preventDefault());
  on("wheel", (event) => {
    if (!stage.player) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 0 ? 1 : 16);
    zoom(Math.exp(clamp(delta * 0.0013, -0.35, 0.35)));
  });
  on("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !stage.player) return;
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
    if (Object.hasOwn(arrows, event.key)) {
      const [x, y] = arrows[event.key];
      if (event.shiftKey) pan(x * 24, y * 24);
      else turn(x * 10, y * 6);
    } else if (["+", "="].includes(event.key)) zoom(0.85);
    else if (event.key === "-") zoom(1 / 0.85);
    else return;
    event.preventDefault();
  });

  function glide(next, instant) {
    animation = null;
    if (next.inspect) stage.studyFrame = null;
    if (next.yaw !== undefined)
      next.yaw = s.yaw + (((((next.yaw - s.yaw) % 360) + 540) % 360) - 180);
    if (
      instant ||
      ["hand", "tips", "skirt", "parasol", "inspect"].some(
        (key) => key in next && next[key] !== s[key],
      )
    ) {
      Object.assign(s, next);
    } else animation = { from: { ...s }, to: { ...s, ...next }, elapsed: 0 };
    cue();
  }
  return {
    zoom,
    detach() {
      if (animation) Object.assign(s, animation.to);
      animation = null;
      active.clear();
    },
    reset(instant) {
      stop();
      glide({ ...preset("full", stage), ...stage.angles }, instant);
    },
    view(name, instant) {
      const dest = preset(name, stage);
      if (onDetail(s) && standard.includes(name)) Object.assign(dest, stage.angles);
      glide(dest, instant);
    },
    angle(yaw, instant) {
      stop();
      glide({ yaw, pitch: 0 }, instant);
    },
    tick(dt) {
      if (!animation) return false;
      animation.elapsed += dt;
      const t = smoothstep(animation.elapsed, 0, 0.36);
      for (const key of ["scale", "yaw", "pitch", "x", "y"])
        s[key] = lerp(animation.from[key], animation.to[key], t);
      if (t === 1) animation = null;
      return !!animation;
    },
  };
}
