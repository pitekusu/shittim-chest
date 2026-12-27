import { MathUtils } from "three";
import { angles, views, studyLimit } from "./rig/stage.js";
import { parasolViews } from "./rig/hand-inspection.js";

const { clamp, lerp, smoothstep } = MathUtils;
const base = {
  x: 0,
  y: 0,
  inspect: false,
  temple: false,
  skirt: false,
  hand: "",
  tips: false,
  parasol: "",
};
const onDetail = (s) => s.inspect || s.skirt || s.hand || s.parasol;
const standard = ["full", "waist", "head"];

function preset(name) {
  if (standard.includes(name)) return { ...base, scale: views[name].scale };
  if (name === "rear") {
    return { ...base, inspect: true, yaw: -180, pitch: 0, scale: 0.521, x: 0.006, y: 0.007 };
  }
  if (name === "inspect" || name === "temple")
    return {
      ...base,
      inspect: true,
      temple: name === "temple",
      yaw: 0,
      pitch: 0,
      scale: name === "temple" ? 0.178 : views.inspect.scale,
    };
  if (["skirt", "knees", "shoes"].includes(name)) {
    const yaw = name === "knees" ? 80 : name === "shoes" ? -27 : -10;
    return {
      ...base,
      skirt: name,
      scale: views[name].scale,
      yaw,
      pitch: name === "shoes" ? 10 : 2.11,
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
    scale: tips ? 0.089 : views.hands.scale,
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
  function zoom(factor) {
    animation = null;
    const [min, max] = s.parasol
      ? [0.042, 1.34]
      : s.hand
        ? [0.041, 0.25]
        : s.temple
          ? [0.084, 0.452]
          : [0.178, 2.482];
    s.scale = clamp(s.scale * factor, min, max);
    if ((s.inspect && s.scale >= studyLimit) || (s.skirt && s.scale >= views.full.scale)) {
      s.inspect = s.skirt = false;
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
    if (next.yaw !== undefined)
      next.yaw = s.yaw + (((((next.yaw - s.yaw) % 360) + 540) % 360) - 180);
    if (
      instant ||
      ["hand", "tips", "skirt", "parasol", "inspect", "temple"].some(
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
      glide({ ...preset("full"), ...angles }, instant);
    },
    view(name, instant) {
      const dest = preset(name);
      if (onDetail(s) && standard.includes(name)) Object.assign(dest, angles);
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
