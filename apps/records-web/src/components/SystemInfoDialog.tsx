import { lazy, Suspense, type RefObject } from "react";

import styles from "../styles/systemInfo.module.css";
import { BrandMark } from "./Brand";
import { RouteChunkBoundary, RouteLoadingFallback } from "./RouteChunkBoundary";

const SystemInfoContent = lazy(() => import("./SystemInfoContent"));

export function SystemInfoDialog({
  dialogRef,
  open,
  onClose,
}: {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly open: boolean;
  readonly onClose: () => void;
}) {
  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      closedby="any"
      aria-labelledby="system-info-title"
      onClose={onClose}
    >
      <header className={styles.header}>
        <BrandMark compact />
        <div className={styles.heading}>
          <span lang="en">RECORDS WEB</span>
          <h2 id="system-info-title">シッテムの箱について</h2>
        </div>
        <button
          className={styles.close}
          type="button"
          aria-label="閉じる"
          onClick={() => dialogRef.current?.close()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </header>
      {open && (
        <RouteChunkBoundary>
          <Suspense fallback={<RouteLoadingFallback />}>
            <SystemInfoContent />
          </Suspense>
        </RouteChunkBoundary>
      )}
    </dialog>
  );
}
