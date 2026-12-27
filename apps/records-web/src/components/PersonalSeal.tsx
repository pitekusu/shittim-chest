import type { ParticipantSlot } from "../api/types";
import seals from "../assets/personal-seals.svg?no-inline";
import styles from "../styles/personalSeal.module.css";

const plates = {
  "participant-a": "whale",
  "participant-b": "crane",
  "participant-c": "square",
} as const;

// Wait for the signature itself, even when there is a tall illustration above it.
function pressOnce(seal: HTMLSpanElement | null) {
  if (!seal || typeof IntersectionObserver === "undefined" || !window.matchMedia) return;
  const skip = window.matchMedia(
    "(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  if (skip.matches) return;
  const finish = (event?: Event) => {
    if (event?.type === "animationend" && event.target !== seal) return;
    observer.disconnect();
    skip.removeEventListener("change", finish);
    seal.removeEventListener("animationend", finish);
    delete seal.dataset.stamp;
  };
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (!entry || entry.intersectionRatio < 0.7) return;
      observer.disconnect();
      if (document.hidden) return finish();
      seal.dataset.stamp = "press";
    },
    { threshold: 0.7, rootMargin: "0px 0px -72px" },
  );
  seal.dataset.stamp = "waiting";
  observer.observe(seal);
  skip.addEventListener("change", finish);
  seal.addEventListener("animationend", finish);
  return finish;
}

export function PersonalSeal({
  slot,
  placement,
}: {
  readonly slot: ParticipantSlot;
  readonly placement: "index" | "letter" | "envelope" | "postmark";
}) {
  const plate = plates[slot];
  const sticker = plate !== "square";
  const href = `${seals}#${plate}`;
  const viewBox = sticker ? "-2 -2 52 52" : "0 0 100 100";
  return (
    <span
      aria-hidden="true"
      data-seal={plate}
      className={`${styles[placement]} ${sticker ? styles.sticker : styles.hanko}`}
      ref={placement === "letter" ? pressOnce : undefined}
    >
      <svg viewBox={viewBox} preserveAspectRatio="xMinYMid slice">
        <use href={href} />
      </svg>
      {sticker && placement === "letter" && (
        <svg viewBox={viewBox} className={styles.corner} preserveAspectRatio="xMaxYMid slice">
          <use href={href} />
        </svg>
      )}
    </span>
  );
}
