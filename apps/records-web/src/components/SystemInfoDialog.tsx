import { lazy, Suspense, useLayoutEffect, useRef, useState, type RefObject } from "react";

import book from "../styles/book.module.css";
import common from "../styles/common.module.css";
import styles from "../styles/systemInfo.module.css";
import { ArchiveSeal } from "./Brand";
import { RouteChunkBoundary } from "./RouteChunkBoundary";

const SystemInfoContent = lazy(() => import("./SystemInfoContent"));

function readLayout() {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const width = document.documentElement.clientWidth / rem;
  const height = window.innerHeight / rem;
  if (height < 25) return "landscape";
  if (height < 42) return "short";
  if (width < 36) return "narrow";
  if (width < 73 || height < 44.5) return "tablet";
  return height < 53.5 ? "low" : "spread";
}

export type SystemInfoLayout = ReturnType<typeof readLayout>;

function SystemInfoError() {
  return (
    <div className={styles.notice} role="alert">
      <h3 className={common.japaneseHeading}>
        システム構成を
        <wbr />
        読み込めませんでした
      </h3>
      <p className={common.japaneseText}>通信状態を確認して、ページを再読み込みしてください。</p>
      <button type="button" onClick={() => window.location.reload()}>
        ページを再読み込み
      </button>
    </div>
  );
}

export function SystemInfoDialog({
  dialogRef,
  open,
  onClose,
}: {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const [layout, setLayout] = useState<SystemInfoLayout>(readLayout);
  const compact = layout !== "spread" && layout !== "low";

  // The tab count and page size must follow text zoom as well as viewport changes.
  useLayoutEffect(() => {
    if (!open || !title.current) return;
    const measure = () => setLayout(readLayout());
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(title.current);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.dialog} ${book.volume}`}
      data-layout={layout}
      data-compact={compact ? "" : undefined}
      closedby="any"
      aria-labelledby="system-info-title"
      onClose={onClose}
    >
      <div className={styles.book}>
        <div className={styles.heading}>
          <ArchiveSeal className={styles.seal} />
          <h2 ref={title} id="system-info-title" className={common.japaneseHeading}>
            シッテムの箱
            <wbr />
            について
          </h2>
        </div>
        <button
          className={styles.close}
          type="button"
          aria-label="閉じる"
          onClick={() => dialogRef.current?.close()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 5 19 19 M19 5 5 19" />
          </svg>
        </button>
        {open && (
          <RouteChunkBoundary fallback={<SystemInfoError />}>
            <Suspense
              fallback={<output className={styles.notice}>システム構成を読み込んでいます。</output>}
            >
              <SystemInfoContent compact={compact} layout={layout} />
            </Suspense>
          </RouteChunkBoundary>
        )}
      </div>
    </dialog>
  );
}
