import { useLayoutEffect, useRef, useState } from "react";

const VOTE_MS = 1440;
const STAMP_MS = 320;
const STAMP_AT = 3 * VOTE_MS;
const END_MS = STAMP_AT + STAMP_MS;
const STATIC =
  "(prefers-reduced-motion: reduce), (forced-colors: active), (prefers-contrast: more), (prefers-reduced-transparency: reduce)";
const settle = "cubic-bezier(.23,1,.32,1)";
const turn = "cubic-bezier(.65,0,.35,1)";

type Phase = "ready" | "playing" | "finished" | "static";
interface Cue {
  phase: Phase;
  voter: number | null;
  revealed: boolean;
}

function canOpen() {
  return (
    typeof IntersectionObserver !== "undefined" &&
    !!Element.prototype.animate &&
    !!window.matchMedia &&
    !window.matchMedia(STATIC).matches
  );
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
    // 封の下端を貼ったまま、ふたに触れる上端だけを起こして離す。
    track("seal", [
      { transform: "none", easing: turn },
      { transform: "perspective(360px) rotateX(-28deg)", offset: 0.135, easing: settle },
      { transform: "none", offset: 0.29 },
      { transform: "none" },
    ]),
    track("slip", [
      { transform: lift(73.8, 0) },
      { transform: lift(73.8, 0), offset: 0.285, easing: turn },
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

export function useVotePlayback(textOnly: boolean) {
  const stage = useRef<HTMLElement>(null);
  const skip = useRef<() => void>(null);
  // 1記録につき一度だけ開く。設定を元に戻しても、読み終えた票を閉じない。
  const [animate] = useState(() => !textOnly && canOpen());
  const [cue, setCue] = useState<Cue>(
    animate
      ? { phase: "ready", voter: 0, revealed: false }
      : { phase: "static", voter: null, revealed: true },
  );

  useLayoutEffect(() => {
    if (!animate) return;
    const area = stage.current!;
    const verdict = area.querySelector<HTMLElement>("[data-verdict]")!;
    const media = window.matchMedia(STATIC);
    const sheets = Array.from(area.querySelectorAll<HTMLElement>("[data-voter]"), envelope);
    const stamp = imprint(area);
    const tracks = [...sheets.flat(), ...stamp];
    for (const animation of tracks) animation.pause();

    let frame = 0;
    let startedAt: number | undefined;
    let last: Cue = { phase: "ready", voter: 0, revealed: false };

    // 3通と印影を同じ時計で進め、投票者・宛名・開票状態が変わる時だけ描画する。
    function paint(time: number, phase: Phase) {
      const voter = time >= STAMP_AT ? null : Math.floor(time / VOTE_MS);
      const revealed = voter === null || time % VOTE_MS >= 655;
      sheets.forEach((animations, i) => {
        const local = Math.min(VOTE_MS, Math.max(0, time - i * VOTE_MS));
        for (const animation of animations) {
          if (animation.currentTime !== local) animation.currentTime = local;
        }
      });
      const contact = Math.max(0, time - STAMP_AT);
      for (const animation of stamp) {
        if (animation.currentTime !== contact) animation.currentTime = contact;
      }
      if (last.phase !== phase || last.voter !== voter || last.revealed !== revealed) {
        last = { phase, voter, revealed };
        setCue(last);
      }
    }

    function finish() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      paint(END_MS, media.matches ? "static" : "finished");
    }
    function tick(now: number) {
      startedAt ??= now;
      const elapsed = now - startedAt;
      if (elapsed >= END_MS) {
        finish();
        return;
      }
      paint(elapsed, "playing");
      frame = requestAnimationFrame(tick);
    }
    function leave() {
      if (last.phase === "playing") finish();
    }

    // 差出人の下の判定欄まで見えた時だけ開始し、離脱・票の選択・設定変更で開票を確定する。
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === area && !entry.isIntersecting) leave();
          if (entry.target !== verdict || last.phase !== "ready" || entry.intersectionRatio < 0.85)
            continue;
          if (document.hidden || document.activeElement?.matches(":focus-visible")) {
            finish();
            return;
          }
          paint(0, "playing");
          frame = requestAnimationFrame(tick);
        }
      },
      { threshold: [0, 0.85], rootMargin: "0px 0px -72px" },
    );
    paint(0, "ready");
    skip.current = finish;
    observer.observe(area);
    observer.observe(verdict);
    media.addEventListener("change", finish);
    document.addEventListener("visibilitychange", leave);
    return () => {
      skip.current = null;
      cancelAnimationFrame(frame);
      observer.disconnect();
      media.removeEventListener("change", finish);
      document.removeEventListener("visibilitychange", leave);
      for (const animation of tracks) animation.cancel();
    };
  }, [animate]);

  return { stage, cue, finish: () => skip.current?.() };
}
