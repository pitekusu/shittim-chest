import { useLoadingMotion } from "../hooks/useLoadingMotion";
import { loadingMessages } from "../lib/routePresentation";
import routeStyles from "../styles/routeMotion.module.css";
import styles from "./RecordLoading.module.css";

function Page({ left = false }: { readonly left?: boolean }) {
  return (
    <>
      <path
        className={styles.paper}
        d={
          left ? "M72 26Q54 16 12 18L12 82Q54 80 72 90Z" : "M72 26Q90 16 132 18L132 82Q90 80 72 90Z"
        }
      />
      <g className={styles.print}>
        <path className={styles.heading} d={left ? "M22 32Q38 32 49 34" : "M81 36Q99 32 115 32"} />
        <path
          className={styles.lines}
          d={
            left
              ? "M22 42Q46 42 63 46M22 49Q46 49 63 53M22 56Q46 56 63 60M22 63Q38 63 48 65"
              : "M81 46Q99 42 122 42M81 53Q99 49 122 49M81 60Q99 56 122 56M81 67Q92 64 101 64"
          }
        />
      </g>
    </>
  );
}

export function PageTurn() {
  return (
    <span className={styles.book} aria-hidden="true">
      <svg
        viewBox="0 0 144 104"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        <path
          className={styles.cover}
          d="M4 25Q58 22 72 31Q86 22 140 25V90Q92 87 81 94Q72 101 63 94Q52 87 4 90Z"
        />
        <path
          className={styles.edge}
          d="M7 21Q52 20 72 29Q92 20 137 21V86Q93 84 76 92Q72 95 68 92Q51 84 7 86Z"
        />
        <path
          className={styles.pages}
          d="M7 82Q55 81 72 90Q89 81 137 82M7 84Q55 83 72 92Q89 83 137 84"
        />
        <path fill="var(--records-persona-cyan)" stroke="none" d="M129 28H143V38H129Z" />
        <path fill="var(--records-persona-pink)" stroke="none" d="M129 43H143V53H129Z" />
        <path fill="var(--records-persona-lavender)" stroke="none" d="M129 58H143V68H129Z" />
        <Page left />
        <Page />
        <g className={styles.turn}>
          <g className={styles.recto}>
            <Page />
          </g>
          <g className={styles.verso}>
            <Page left />
          </g>
        </g>
      </svg>
    </span>
  );
}

export function RecordLoading({ detail = false }: { readonly detail?: boolean }) {
  return (
    <output
      ref={useLoadingMotion()}
      className={routeStyles.opening}
      data-below-filters={!detail || undefined}
    >
      <PageTurn />
      {detail ? loadingMessages.detail : loadingMessages.archive}
    </output>
  );
}
