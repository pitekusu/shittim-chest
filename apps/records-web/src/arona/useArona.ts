import { useEffect, useRef, useState } from "react";
import {
  createViewer,
  type ModelId,
  type Repertoire,
  type Settings,
  type Viewer,
  type View,
} from "./viewer";

const initial = (): Settings => ({
  playing: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  speed: 1,
  background: 0,
  auto: false,
  view: "full",
  motion: "",
  expression: "Auto",
  halo: "",
  tie: 0,
  pins: true,
  lighting: "studio",
  face: {},
  quality: "auto",
  finish: "cel",
  weave: 1,
});

const unsupported = "3D表示を開始できません。WebGL 2に対応したブラウザでお試しください。";
const interrupted = "描画が中断されました。画質を下げて、もう一度お試しください。";
const offline = "モデルを読み込めませんでした。通信状態をご確認ください。";
const isParasol = (view: View) =>
  ["whole", "hold", "stock", "canopy", "tip", "whale", "mark"].includes(view);

const advancedModel = (id: ModelId) => id === 3 || id === "plana";

export function useArona(suspended: boolean) {
  const [model, setModel] = useState<ModelId>(1);
  const advanced = advancedModel(model);
  const [hd, setHd] = useState(true);
  const [settings, setSettings] = useState(initial);
  const [catalog, setCatalog] = useState<Repertoire | null>(null);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [attempt, setAttempt] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const seek = useRef<HTMLInputElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const loading = useRef<HTMLProgressElement>(null);
  const viewer = useRef<Viewer | null>(null);
  const ready = !!catalog?.motions.length && !error;
  const detailed = advanced && hd;

  useEffect(() => {
    if (!canvas.current) return;
    const active = canvas.current;
    let current: Viewer;
    let disposed = false;
    try {
      current = createViewer(active, {
        download(fraction) {
          if (loading.current) loading.current.value = fraction;
        },
        progress(time, duration) {
          if (seek.current) seek.current.value = String(Math.round((time / duration) * 1000));
          const label = time.toFixed(1) + " / " + duration.toFixed(1) + " 秒";
          if (clock.current && clock.current.textContent !== label)
            clock.current.textContent = label;
        },
        manual() {
          setSettings((s) => ({ ...s, auto: false }));
        },
        freeView() {
          setSettings((s) => (s.view ? { ...s, view: "" } : s));
        },
        failed() {
          setError(interrupted);
        },
        textureFailed() {
          setSettings((s) => ({ ...s, finish: "cel" }));
          setWarning("立体調の画像を読み込めなかったため、セル画調で表示しています。");
        },
      });
    } catch {
      queueMicrotask(() => {
        if (!disposed) setError(unsupported);
      });
      return () => {
        disposed = true;
      };
    }
    viewer.current = current;
    return () => {
      current.dispose();
      viewer.current = null;
    };
  }, [attempt]);

  useEffect(() => {
    viewer.current?.suspend(suspended);
  }, [suspended, attempt]);

  useEffect(() => {
    const current = viewer.current;
    if (!current) return;
    const request = new AbortController();
    if (loading.current) loading.current.value = 0;
    if (seek.current) seek.current.value = "0";
    void current.open(model, detailed, request.signal).then(
      (items) => {
        if (request.signal.aborted) return;
        setCatalog(items);
        if (items.expressions.length) {
          setSettings((s) =>
            items.expressions.some((item) => item.id === s.expression)
              ? s
              : { ...s, expression: "Auto" },
          );
        }
      },
      () => {
        if (!request.signal.aborted) setError(offline);
      },
    );
    return () => request.abort();
  }, [attempt, model, detailed]);

  useEffect(() => {
    viewer.current?.configure(settings);
  }, [settings, attempt]);

  useEffect(() => {
    if (!warning) return;
    const timer = window.setTimeout(() => setWarning(""), 4000);
    return () => window.clearTimeout(timer);
  }, [warning]);

  function patch(change: Partial<Settings>) {
    setSettings((s) => ({ ...s, ...change }));
  }
  function prepare() {
    setCatalog(null);
    setError("");
    setWarning("");
    if (error) setAttempt((n) => n + 1);
  }
  function choose(next: ModelId) {
    if (next === model) return;
    prepare();
    setModel(next);
    setSettings((s) => ({
      ...s,
      motion:
        (advanced && advancedModel(next)) ||
        (next !== "abe" && (s.motion === "Wave" || s.motion === "Idle"))
          ? s.motion
          : "",
      ...((model === "abe" || next === "abe") && { expression: "Auto", halo: "", face: {} }),
      view: ["full", "head", "waist", ""].includes(s.view) ? s.view : "full",
      quality: advancedModel(next) ? (advanced ? s.quality : hd ? "fine" : "low") : "auto",
    }));
  }
  function showHd(value: boolean) {
    if (value === hd) return;
    prepare();
    setHd(value);
    patch({ quality: value ? "fine" : "low" });
  }
  function motion(id: string) {
    patch({
      motion: id,
      ...(isParasol(settings.view) && id !== "Portrait" ? { view: "full" } : {}),
    });
  }
  function frame(view: View) {
    patch({ view, auto: false, ...(isParasol(view) ? { motion: "Portrait" } : {}) });
    if (settings.view === view) viewer.current?.frame(view);
  }
  function reset() {
    patch({ auto: false, view: "full" });
    viewer.current?.reset();
  }
  function play() {
    patch({ playing: !settings.playing });
  }

  async function save() {
    const current = viewer.current;
    if (!current || !ready) return;
    try {
      const data = await current.snapshot();
      if (current !== viewer.current) return;
      const url = URL.createObjectURL(data);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        model === "abe" ? "Abe.png" : model === "plana" ? "Plana.png" : "Arona-" + model + ".png";
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (current === viewer.current) setWarning("画像を保存できませんでした。");
    }
  }

  return {
    model,
    advanced,
    choose,
    detailed,
    showHd,
    settings,
    patch,
    motions: catalog?.motions ?? [],
    expressions: catalog?.expressions ?? [],
    shapes: catalog?.shapes ?? [],
    presets: catalog?.presets ?? {},
    halos: catalog?.halos ?? [],
    motion,
    frame,
    canvas,
    seek,
    clock,
    loading,
    viewer,
    ready,
    error,
    warning,
    attempt,
    retry: prepare,
    reset,
    play,
    save,
  };
}

export type Arona = ReturnType<typeof useArona>;
