import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { MemorialLetter } from "./MemorialLetter";
import styles from "../styles/memorial.module.css";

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
    transitionRef.current?.style.setProperty("--opening-time", `${remaining}ms`);
    const timeout = window.setTimeout(() => complete(), remaining);
    return () => window.clearTimeout(timeout);
  }, [checking]);

  return createPortal(
    <dialog
      ref={transitionRef}
      className={styles.entryTransition}
      data-checking={checking || undefined}
      data-tone={tone}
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
      <div className={styles.entrySky} aria-hidden="true" />
      <div className={styles.entryHalo} aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div className={styles.entryEmblem} aria-hidden="true">
        <MemorialLetter />
        {!checking && (
          <svg className={styles.crest} viewBox="0 0 480 240" fill="none">
            <circle cx="240" cy="120" r="90" stroke="currentColor" />
            <circle
              cx="240"
              cy="120"
              r="104"
              stroke="currentColor"
              strokeDasharray="1 8"
              strokeWidth="3"
            />
            <path d="M40 120h400M240 4v232" stroke="currentColor" />
            <path
              d="m240 24 96 96-96 96-96-96z"
              fill="#0a3666"
              stroke="currentColor"
              strokeWidth="3"
            />
            <path d="m240 40 80 80-80 80-80-80z" stroke="#fcdf9c" strokeWidth="2" />
            {/* Align the filled heart's visual center with the diamond at (240, 120). */}
            <g transform="translate(0 10)">
              <path
                d="M240 160 200 118C173 85 218 59 240 93 262 59 307 85 280 118Z"
                fill="currentColor"
              />
              <path d="m240 144-29-31c-18-22 12-41 29-9 17-32 47-13 29 9z" fill="white" />
            </g>
            <path
              d="m56 94 66 5 14 12H88zm42 38h36l22 21h-26zm326-38-66 5-14 12h48zm-42 38h-36l-22 21h26z"
              fill="currentColor"
            />
            <path
              d="M34 97q0 23 23 23-23 0-23 23 0-23-23-23 23 0 23-23m412 0q0 23 23 23-23 0-23 23 0-23-23-23 23 0 23-23"
              fill="#fcdf9c"
            />
          </svg>
        )}
      </div>
      <h1>{requesterName}</h1>
      <p className={styles.entryMessage}>
        {checking
          ? "メモリアルロビー"
          : participantName
            ? `${participantName}との思い出をひらいています`
            : "大切な思い出をひらいています"}
      </p>
      <div className={styles.entryProgress} aria-hidden="true">
        <span />
      </div>
    </dialog>,
    document.body,
  );
}
