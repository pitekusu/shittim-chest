import { controls } from "./controls.js";
import { motionsOf, readModel, studioTexture } from "./models.js";
import { Stage } from "./rig/stage.js";

// One WebGL context for the lifetime of this page. No model or animation
// state is kept in module scope or persisted across visits.
export function createViewer(canvas, events) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const stage = new Stage(canvas);
  let options, applied, motions, hd, finishRequest;
  let running = false,
    suspended = false,
    frame = 0,
    last = 0,
    resizeNeeded = true;
  let quick = 0,
    slow = 0,
    adaptive = 0;

  function cue() {
    if (running && !suspended && !frame && !document.hidden) frame = requestAnimationFrame(tick);
  }
  const orbit = controls(canvas, stage, signal, cue, events.manual, events.freeView);
  function resize() {
    const w = Math.max(1, canvas.clientWidth),
      h = Math.max(1, canvas.clientHeight);
    const mode = options.quality;
    const budget = Math.min(w, h) < 601 ? 1160000 : 1940000;
    const scale =
      mode === "low"
        ? Math.min(1, Math.sqrt(595000 / (w * h)))
        : mode === "fine"
          ? Math.min(Math.max(1.5, devicePixelRatio), 2.5, Math.sqrt(3420000 / (w * h)))
          : Math.min(Math.max(1, devicePixelRatio), 2, Math.sqrt(budget / (w * h))) *
            [1, 0.873, 0.714][adaptive];
    const aa =
      mode === "fine"
        ? 1.78
        : mode === "low"
          ? 1
          : adaptive === 0
            ? scale > 1.3
              ? 1.28
              : 1.65
            : adaptive === 1
              ? 1.19
              : 1;
    stage.uiInset = w < 620 && w / h < 1.5 && !canvas.closest("[data-clean]") ? 70 / h : 0;
    stage.resize(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), aa);
    resizeNeeded = false;
  }
  const observer = new ResizeObserver(() => {
    resizeNeeded = true;
    cue();
  });
  observer.observe(canvas);
  function pauseFrames() {
    cancelAnimationFrame(frame);
    frame = last = 0;
  }
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) pauseFrames();
      else cue();
    },
    { signal },
  );
  function failure() {
    running = false;
    pauseFrames();
    events.failed();
  }
  canvas.addEventListener("webglcontextlost", failure, { signal });
  function tick(now) {
    frame = 0;
    if (!running || document.hidden) return;
    const passed = last ? (now - last) / 1000 : 0;
    last = now;
    const dt = Math.min(passed, 0.12);
    try {
      if (resizeNeeded) resize();
      const gliding = orbit.tick(dt);
      stage.render(dt);
      const { playing, changing, time, duration } = stage.player;
      events.progress(time, duration);
      if (playing && options.quality === "auto" && passed > 0) {
        slow = passed > 0.042 ? slow + 1 : Math.max(0, slow - 1);
        quick = passed < 0.018 ? quick + 1 : Math.max(0, quick - 9);
        if ((slow >= 13 && adaptive < 2) || (quick >= 178 && adaptive > 0)) {
          adaptive += slow >= 13 ? 1 : -1;
          slow = quick = 0;
          resizeNeeded = true;
        }
      }
      if (playing || changing || gliding || resizeNeeded) cue();
      else last = 0;
    } catch {
      failure();
    }
  }

  function configure(next) {
    options = next;
    if (!stage.player) return;
    const player = stage.player;
    player.playing = next.playing;
    player.speed = next.speed;
    stage.state.theme = next.background;
    stage.state.auto = next.auto;
    if (!applied || next.quality !== applied.quality) {
      slow = quick = adaptive = 0;
      resizeNeeded = true;
    }
    const instant = !applied || reduced.matches;
    if (!applied || next.motion !== applied.motion) {
      const index = Math.max(
        0,
        motions.findIndex((item) => item.id === next.motion),
      );
      const still = instant || !next.playing || Object.hasOwn(stage.parasolViews, next.view);
      player.go(index, still, still ? motions[index].focus : undefined);
    }
    if (next.view && next.view !== applied?.view) {
      // Keep a manually adjusted common camera when comparing generations.
      // Detail views are attached to the previous model's bones.
      const s = stage.state;
      const detail = s.inspect || s.hand || s.parasol || s.skirt;
      if (applied || detail || !["head", "waist", "full"].includes(next.view))
        orbit.view(next.view, instant);
    }
    stage.portrait?.configure(next);
    if (stage.correct) {
      stage.correct.lighting.weave.value = next.weave;
      if (next.expression !== applied?.expression || next.halo !== applied?.halo) {
        player.express(next.expression, instant || !next.playing, next.halo || null);
      }
      if (next.finish !== applied?.finish) {
        finishRequest?.abort();
        const request = new AbortController();
        finishRequest = request;
        stage
          .setFinish(next.finish, studioTexture(stage.model, hd), request.signal)
          .then(cue)
          .catch(() => {
            if (!request.signal.aborted) events.textureFailed();
          });
      }
    }
    applied = next;
    cue();
  }

  function unload() {
    running = false;
    pauseFrames();
    finishRequest?.abort();
    orbit.detach();
    stage.release();
    applied = null;
  }
  return {
    async open(model, detailed, requestSignal) {
      unload();
      hd = detailed;
      const gltf = await readModel(model, hd, requestSignal, events.download);
      requestSignal.throwIfAborted();
      motions = motionsOf(gltf);
      stage.attach(gltf, model);
      running = true;
      configure(options);
      const { expressions = [], halos = [] } = gltf.scene.userData;
      if (stage.portrait) {
        const data = gltf.scene.userData;
        const labels = (items) => Object.entries(items).map(([id, name]) => ({ id, name }));
        return {
          motions,
          expressions: labels(data.expressionLabels),
          halos,
          shapes: labels(data.shapeLabels),
          presets: data.expressionPresets,
        };
      }
      return { motions, expressions, halos };
    },
    configure,
    suspend(value) {
      suspended = value;
      if (suspended) pauseFrames();
      else cue();
    },
    seek(fraction) {
      if (!stage.player) return;
      stage.player.seek(fraction * stage.player.duration);
      cue();
    },
    zoom: orbit.zoom,
    frame(name) {
      orbit.view(name, reduced.matches);
    },
    reset() {
      // The same event also restores the highlighted preset in React.
      // Keep its update from replacing this return to the default angle.
      if (applied) applied = { ...applied, view: "full" };
      orbit.reset(reduced.matches);
    },
    angle(yaw) {
      orbit.angle(yaw, reduced.matches);
    },
    snapshot() {
      return stage.snapshot(2560, stage.state.theme === 3);
    },
    dispose() {
      lifetime.abort();
      observer.disconnect();
      unload();
      stage.dispose();
    },
  };
}
