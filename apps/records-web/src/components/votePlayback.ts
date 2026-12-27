import { useLayoutEffect, useRef, useState } from "react";

export const VOTE_MS = 1440;
const STAMP_MS = 320;
const STAMP_AT = 3 * VOTE_MS;
export const END_MS = STAMP_AT + STAMP_MS;
const STATIC =
  "(prefers-reduced-motion: reduce), (forced-colors: active), (prefers-contrast: more), (prefers-reduced-transparency: reduce)";
const settle = "cubic-bezier(.23,1,.32,1)";
const turn = "cubic-bezier(.65,0,.35,1)";

type Phase = "ready" | "playing" | "paused" | "finished" | "static";
interface Cue {
  phase: Phase;
  voter: number | null;
  revealed: boolean;
  slow: boolean;
}

function motionDisabled() {
  return !Element.prototype.animate || !window.matchMedia || window.matchMedia(STATIC).matches;
}

function envelope(element: HTMLElement, index: number) {
  const hinge = (angle: number) => `perspective(680px) rotateX(${angle}deg)`;
  const lift = (y: number, angle: number) => `translateY(${y}%) rotate(${angle}deg)`;
  const tilt = [-1.4, 0.7, 1.25][index];
  const track = (part: string, frames: Keyframe[]) =>
    element.querySelector<HTMLElement>(`[data-${part}]`)!.animate(frames, {
      duration: VOTE_MS,
      fill: "both",
    });

  return [
    // 同じ折り目を軸に表裏を返す。小口が真横を向く瞬間だけ、ふたを便箋の奥へ送る。
    track("fold", [
      { transform: hinge(0), zIndex: 4 },
      { transform: hinge(0), zIndex: 4, offset: 0.065, easing: "cubic-bezier(.5,0,.78,.48)" },
      { transform: hinge(90), zIndex: 4, offset: 0.25 },
      { transform: hinge(90), zIndex: 1, offset: 0.2501, easing: "cubic-bezier(.22,.52,.5,1)" },
      { transform: hinge(180), zIndex: 1, offset: 0.435 },
      { transform: hinge(180), zIndex: 1 },
    ]),
    // ふたの下の隙間から、宛名の一画だけが先に見えないようにする。
    track("address", [
      { opacity: 0 },
      { opacity: 0, offset: 0.34 },
      { opacity: 1, offset: 0.39 },
      { opacity: 1 },
    ]),
    track("wax", [
      { transform: "scale(1)" },
      { transform: "scale(.945)", offset: 0.066 },
      { transform: "scale(1)", offset: 0.15 },
    ]),
    track("slip", [
      { transform: lift(72, 0) },
      { transform: lift(72, 0), offset: 0.285, easing: turn },
      { transform: lift(-2.4, tilt * 1.2), offset: 0.69, easing: settle },
      { transform: lift(0, tilt), offset: 0.84 },
      { transform: lift(0, tilt) },
    ]),
  ];
}

function imprint(stage: HTMLElement) {
  const ink = stage.querySelector<HTMLElement>("[data-imprint]")!;
  const count = stage.querySelector<HTMLElement>("[data-count]")!;
  const timing = { duration: STAMP_MS, fill: "both" } as const;
  // 道具の姿は出さず、着地の前後だけ大きさとインクの濃さを変える。
  return [
    ink.animate(
      [
        { opacity: 0, transform: "scale(1.2)", easing: "cubic-bezier(.6,0,.85,.46)" },
        { opacity: 0.12, transform: "scale(1.075)", offset: 0.18 },
        { opacity: 1, transform: "scale(.965,.93)", offset: 0.26, easing: settle },
        { opacity: 1, transform: "scale(1.012,1.025)", offset: 0.62, easing: settle },
        { opacity: 1, transform: "scale(1)" },
      ],
      timing,
    ),
    // 印影が着地してから票数と判定理由が続く。
    count.animate(
      [
        { opacity: 0 },
        { opacity: 0, offset: 0.42, easing: settle },
        { opacity: 1, offset: 0.84 },
        { opacity: 1 },
      ],
      timing,
    ),
  ];
}

function playback(
  stage: HTMLElement,
  slider: HTMLInputElement,
  report: (cue: Cue) => void,
  textOnly: boolean,
) {
  const media = window.matchMedia?.(STATIC);
  slider.style.setProperty("--segment", String((100 * VOTE_MS) / END_MS) + "%");
  const sheets =
    !textOnly && typeof Element.prototype.animate === "function"
      ? Array.from(stage.querySelectorAll<HTMLElement>("[data-voter]"), envelope)
      : [];
  const stamp = sheets.length ? imprint(stage) : [];
  const tracks = [...sheets.flat(), ...stamp];
  const still = () => !sheets.length || !media || media.matches;
  for (const animation of tracks) animation.pause();

  let time = END_MS;
  let single: number | null = null;
  let frame = 0;
  let previous = 0;
  let slow = false;
  let phase: Phase = still() ? "static" : "ready";
  let last: Cue | undefined;
  const stampAt = () => (single === null ? STAMP_AT : VOTE_MS);

  // 逆送りでも表裏・開封位置・印影が一致するよう、全てを同じ時刻で読む。
  // 人・宛名・再生状態が変わる瞬間だけReactを更新する。
  function paint() {
    const stamping = time >= stampAt();
    const voter = stamping ? null : (single ?? Math.floor(time / VOTE_MS));
    const revealed = voter === null || time % VOTE_MS >= 655;
    sheets.forEach((animations, i) => {
      const local =
        single === null
          ? Math.min(VOTE_MS, Math.max(0, time - i * VOTE_MS))
          : i === single
            ? Math.min(time, VOTE_MS)
            : VOTE_MS;
      for (const animation of animations) {
        if (animation.currentTime !== local) animation.currentTime = local;
      }
    });
    const contact = Math.max(0, time - stampAt());
    for (const animation of stamp) {
      if (animation.currentTime !== contact) animation.currentTime = contact;
    }
    // 一票だけを開いた場合も、印影の再生位置は最後の金色の区間に合わせる。
    slider.valueAsNumber = stamping ? STAMP_AT + contact : (single ?? 0) * VOTE_MS + time;
    if (
      !last ||
      last.phase !== phase ||
      last.voter !== voter ||
      last.revealed !== revealed ||
      last.slow !== slow
    ) {
      last = { phase, voter, revealed, slow };
      report(last);
    }
  }

  function stop() {
    cancelAnimationFrame(frame);
    previous = 0;
  }
  function seek(ms = END_MS) {
    stop();
    single = null;
    time = still() ? END_MS : Math.min(END_MS, Math.max(0, ms));
    phase = still() ? "static" : time === END_MS ? "finished" : "paused";
    paint();
  }
  function tick(now: number) {
    if (previous) time += (now - previous) * (slow ? 0.25 : 1);
    previous = now;
    if (time >= stampAt() + STAMP_MS) {
      seek();
      return;
    }
    paint();
    frame = requestAnimationFrame(tick);
  }
  function start(index: number | null = null) {
    if (still()) return;
    stop();
    single = index;
    time = 0;
    resume();
  }
  function resume() {
    phase = "playing";
    paint();
    frame = requestAnimationFrame(tick);
  }
  function pause() {
    if (phase !== "playing") return;
    stop();
    phase = "paused";
    paint();
  }
  function toggle() {
    if (phase === "playing") pause();
    else if (phase === "paused") resume();
    else start();
  }
  function speed() {
    slow = !slow;
    paint();
  }

  const leave = () => {
    if (phase === "playing") seek();
  };
  const preference = () => seek();
  const verdict = stage.querySelector<HTMLElement>("[data-verdict]")!;
  const observer =
    typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.target === stage && !entry.isIntersecting) leave();
              // 封筒の上の余白では開始しない。差出人の下の判定欄まで見えてから一度だけ開く。
              if (
                entry.target !== verdict ||
                phase !== "ready" ||
                entry.intersectionRatio < 0.85 ||
                document.hidden
              )
                continue;
              if (document.activeElement?.matches(":focus-visible")) seek();
              else start();
            }
          },
          { threshold: [0, 0.85], rootMargin: "0px 0px -72px" },
        )
      : null;
  if (phase === "ready") {
    if (observer) time = 0;
    else phase = "finished";
  }
  paint();
  observer?.observe(stage);
  observer?.observe(verdict);
  media?.addEventListener("change", preference);
  document.addEventListener("visibilitychange", leave);
  return {
    toggle,
    speed,
    pause,
    seek,
    start,
    destroy() {
      stop();
      observer?.disconnect();
      media?.removeEventListener("change", preference);
      document.removeEventListener("visibilitychange", leave);
      for (const animation of tracks) animation.cancel();
    },
  };
}

export function useVotePlayback(textOnly: boolean) {
  const stage = useRef<HTMLElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const player = useRef<ReturnType<typeof playback> | null>(null);
  const [cue, setCue] = useState<Cue>(() => ({
    phase: textOnly || motionDisabled() ? "static" : "ready",
    voter: null,
    revealed: true,
    slow: false,
  }));
  useLayoutEffect(() => {
    const control = playback(stage.current!, slider.current!, setCue, textOnly);
    player.current = control;
    return () => {
      control.destroy();
      player.current = null;
    };
  }, [textOnly]);
  return { stage, slider, player, cue };
}
