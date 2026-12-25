import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";

import paper from "../styles/editorialPaper.module.css";

type Cue = { start: number; duration: number };
const entranceDuration = 3000;

// Start each section just before the preceding one settles. Extra ties share
// the last beat, so the length of the entrance never depends on the data.
export const cues = {
  wins: { start: 80, duration: 1000 },
  affection: (rank: number) => ({ start: 840 + Math.min(rank - 1, 2) * 80, duration: 900 }),
  requests: (rank: number) => ({ start: 1660 + Math.min(rank - 1, 9) * 60, duration: 800 }),
  cost: { start: 1850, duration: 880 },
  expense: (index: number) => ({ start: 2000 + index * 60, duration: 700 }),
};

type Draw = (elapsed: number) => void;

// One clock per visit. Register each row as it arrives, but don't spend
// any of its cue while the other initial requests are still loading.
// A frame updates only the decorative layer, never the React tree or live regions.
function createEntrance() {
  const draws = new Set<Draw>();
  let controller: AbortController | undefined;
  let start: number | undefined;
  let frame: number | undefined;
  let elapsed = 0;

  function tick(now: number) {
    start ??= now;
    elapsed = now - start;
    if (elapsed >= entranceDuration) {
      finish();
      return;
    }
    draws.forEach((draw) => draw(elapsed));
    frame = requestAnimationFrame(tick);
  }

  function stop() {
    controller?.abort();
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }

  function play() {
    if (elapsed !== Infinity) frame ??= requestAnimationFrame(tick);
  }

  function finish() {
    stop();
    elapsed = Infinity;
    draws.forEach((draw) => draw(elapsed));
  }

  function listen() {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
    if (motion.matches || document.hidden) {
      finish();
      return;
    }
    controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    motion.addEventListener("change", finish, options);
    document.addEventListener("visibilitychange", finish, options);
    document.addEventListener("click", finish, options);
    document.addEventListener("keydown", finish, options);
    window.addEventListener("beforeprint", finish, options);
    return stop;
  }

  function reveal<T extends Element>(cue: Cue, paint: (node: T, progress: number) => void) {
    return (node: T | null) => {
      if (!node || elapsed === Infinity) return;
      const draw = (time: number) => {
        if (time <= cue.start) return;
        const t = Math.min(1, (time - cue.start) / cue.duration);
        paint(node, 1 - (1 - t) ** 2);
        if (t === 1) draws.delete(draw);
      };
      draws.add(draw);
      if (elapsed <= cue.start) paint(node, 0);
      else draw(elapsed);
      return () => {
        // React can reuse a row for a refreshed result before its cue ends.
        if (draws.delete(draw)) paint(node, 1);
      };
    };
  }

  return { listen, play, reveal };
}

const Entrance = createContext<ReturnType<typeof createEntrance> | null>(null);

export function RankingEntrance({
  ready,
  children,
}: {
  readonly ready: boolean;
  readonly children: ReactNode;
}) {
  const [entrance] = useState(createEntrance);
  useLayoutEffect(() => entrance.listen(), [entrance]);
  useLayoutEffect(() => {
    if (ready) entrance.play();
  }, [entrance, ready]);
  return <Entrance value={entrance}>{children}</Entrance>;
}

export function useRankingReveal() {
  return useContext(Entrance)?.reveal;
}

export function revealBar(node: HTMLElement, progress: number) {
  node.style.clipPath = progress === 1 ? "" : `inset(0 ${(1 - progress) * 100}% 0 0)`;
}

const digits = new Intl.NumberFormat("ja-JP");

export function RankingNumber({
  cue,
  value,
  format = "count",
  suffix = "",
}: {
  readonly cue: Cue;
  readonly value: number | bigint;
  readonly format?: "count" | "points" | "yen";
  readonly suffix?: string;
}) {
  const reveal = useRankingReveal();
  const label = (n: number | bigint) =>
    (format === "yen" ? "¥" : "") + (format === "points" ? String(n) : digits.format(n)) + suffix;
  const target = Number(value);
  if (!reveal || !Number.isSafeInteger(target) || target === 0) return label(value);
  return (
    <span className={paper.counter}>
      <span
        aria-hidden="true"
        ref={reveal(cue, (node: HTMLSpanElement, progress) => {
          if (progress === 1) {
            delete node.dataset.current;
          } else {
            const next =
              progress === 0 && format === "yen" ? "—" : label(Math.round(target * progress));
            if (node.dataset.current !== next) node.dataset.current = next;
          }
        })}
      />
      <span>{label(value)}</span>
    </span>
  );
}
