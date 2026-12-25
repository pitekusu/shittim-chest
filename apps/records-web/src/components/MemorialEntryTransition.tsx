import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { MemorialLetter } from "./MemorialLetter";
import book from "../styles/book.module.css";
import styles from "../styles/memorialEntry.module.css";

const COVER_MS = 2_000;
const OPENING_MS = 5_000;
const reducedMotion = "(prefers-reduced-motion: reduce)";
const staticCover =
  "(forced-colors: active), (prefers-reduced-transparency: reduce), (prefers-contrast: more)";

export function MemorialEntryTransition({
  checking,
  onCovered,
  onCancelCheck,
  requesterName,
  tone,
  participantName,
  onComplete,
}: {
  readonly checking: boolean;
  readonly onCovered?: () => void;
  readonly onCancelCheck: () => Promise<void>;
  readonly requesterName: string;
  readonly participantName?: string;
  readonly tone?: "cyan" | "pink" | "lavender";
  readonly onComplete: () => void;
}): React.JSX.Element {
  const complete = useEffectEvent(onComplete);
  const covered = useEffectEvent(() => onCovered?.());
  const transitionRef = useRef<HTMLDialogElement>(null);
  const startedAt = useRef(0);
  const [still, setStill] = useState(
    () => window.matchMedia(reducedMotion).matches || window.matchMedia(staticCover).matches,
  );
  const arriving = onCovered !== undefined;
  const stopMotion = useEffectEvent(() => {
    // Never put a vanished envelope back over a partially revealed lobby.
    if (!checking && !arriving) complete();
    else setStill(true);
  });

  useLayoutEffect(() => {
    const element = transitionRef.current;
    if (element === null) return;
    startedAt.current = performance.now();
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
    element.focus();
    const motion = window.matchMedia(reducedMotion);
    const contrast = window.matchMedia(staticCover);
    const stop = () => stopMotion();
    motion.addEventListener("change", stop);
    contrast.addEventListener("change", stop);
    return () => {
      motion.removeEventListener("change", stop);
      contrast.removeEventListener("change", stop);
      if (element.open && typeof element.close === "function") element.close();
      else element.removeAttribute("open");
    };
  }, []);

  useLayoutEffect(() => {
    const element = transitionRef.current;
    if (!element || still) return;
    // Text zoom can make the sidebar wider than its nominal width. Its left edge
    // also moves on wide screens. Follow both edges, including during rotation.
    const sidebar = document.querySelector<HTMLElement>("[data-archive-sidebar]");
    const measure = () => {
      const bounds = sidebar?.getBoundingClientRect();
      element.style.setProperty("--dock", (bounds?.width ?? 0) + "px");
      element.style.setProperty("--margin", (bounds?.left ?? 0) + "px");
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (sidebar) observer.observe(sidebar);
    return () => observer.disconnect();
  }, [still]);

  useLayoutEffect(() => {
    if (!arriving) return;
    if (still) {
      covered();
      return;
    }
    const timer = window.setTimeout(() => covered(), COVER_MS);
    return () => window.clearTimeout(timer);
  }, [arriving, still]);

  useLayoutEffect(() => {
    if (arriving || checking) return;
    // The static version retains the original reading time, including the lookup.
    const elapsed = performance.now() - startedAt.current;
    const remaining = still ? Math.max(1_000, 3_000 - elapsed) : OPENING_MS;
    if (window.scrollY) window.scrollTo({ top: 0, behavior: "instant" });
    const timer = window.setTimeout(() => complete(), remaining);
    return () => window.clearTimeout(timer);
  }, [arriving, checking, still]);

  return createPortal(
    <dialog
      ref={transitionRef}
      className={`${book.volume} ${styles.entry}`}
      data-checking={checking || undefined}
      data-arriving={arriving || undefined}
      data-still={still || undefined}
      data-tone={checking ? undefined : tone}
      aria-label={
        checking ? "メモリアルロビーの入室を確認しています" : "メモリアルロビーへログインしています"
      }
      aria-live="polite"
      aria-busy="true"
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        if (checking) void onCancelCheck();
      }}
    >
      <div
        key={arriving ? "close" : "open"}
        className={styles.cover}
        data-memorial-cover=""
        aria-hidden="true"
      >
        <div className={styles.cloth} />
        <div className={styles.spine} />
      </div>
      <div className={styles.inside}>
        <div className={styles.stationery}>
          <MemorialLetter state={checking ? "locked" : arriving ? "sealed" : "open"} />
        </div>
        <div className={styles.salutation}>
          <h1>
            <bdi>{requesterName}</bdi>
            <span>さんへ</span>
          </h1>
          <p aria-live="polite">
            {checking
              ? "入室を確認しています"
              : participantName
                ? `${participantName}との思い出をひらいています`
                : "これまでの思い出をひらいています"}
          </p>
          <span aria-hidden="true" className={styles.thread} />
        </div>
      </div>
      <div className={styles.escape} aria-hidden={!checking}>
        <kbd>Esc</kbd> で確認を中断
      </div>
    </dialog>,
    document.body,
  );
}
