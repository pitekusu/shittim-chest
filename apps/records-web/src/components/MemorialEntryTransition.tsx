import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { MemorialLetter } from "./MemorialLetter";
import book from "../styles/book.module.css";
import styles from "../styles/memorialEntry.module.css";

const ENTRY_DURATION_MS = 3_000;
const MIN_OPENING_MS = 1_000;

export function MemorialEntryTransition({
  checking,
  onCancelCheck,
  requesterName,
  tone,
  participantName,
  onComplete,
}: {
  readonly checking: boolean;
  readonly onCancelCheck: () => Promise<void>;
  readonly requesterName: string;
  readonly participantName?: string;
  readonly tone?: "cyan" | "pink" | "lavender";
  readonly onComplete: () => void;
}): React.JSX.Element {
  const complete = useEffectEvent(onComplete);
  const transitionRef = useRef<HTMLDialogElement>(null);
  const startedAt = useRef(0);

  useLayoutEffect(() => {
    const element = transitionRef.current;
    if (element === null) return;
    startedAt.current = performance.now();
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
    element.focus();
    return () => {
      if (element.open && typeof element.close === "function") element.close();
      else element.removeAttribute("open");
    };
  }, []);

  useLayoutEffect(() => {
    if (checking) return;
    // Count the sealed envelope toward the three seconds, but always show the reveal.
    const elapsed = performance.now() - startedAt.current;
    const remaining = Math.max(MIN_OPENING_MS, ENTRY_DURATION_MS - elapsed);
    const timeout = window.setTimeout(() => complete(), remaining);
    return () => window.clearTimeout(timeout);
  }, [checking]);

  return createPortal(
    <dialog
      ref={transitionRef}
      className={`${book.volume} ${styles.entry}`}
      data-checking={checking || undefined}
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
      <div className={styles.binding}>
        <div className={styles.inscription}>メモリアルロビー</div>
      </div>
      <div className={styles.inside}>
        <div className={styles.stationery}>
          <MemorialLetter opened={!checking} />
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
