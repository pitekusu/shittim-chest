import { useEffect, useEffectEvent, useState } from "react";

import book from "../styles/book.module.css";
import styles from "../styles/brandTransition.module.css";
import common from "../styles/common.module.css";
import { ArchiveSeal, BookCover, BookIndex } from "./Brand";

const reducedMotion = "(prefers-reduced-motion: reduce)";
const staticSheet =
  "(forced-colors: active), (prefers-contrast: more), (prefers-reduced-transparency: reduce)";

export function BrandTransition({
  action,
  onComplete,
}: {
  readonly action: "login" | "logout";
  readonly onComplete: () => void;
}): React.JSX.Element {
  const entering = action === "login";
  const result = entering ? "ログインしました" : "ログアウトしました";
  const greeting = entering ? "Welcome," : "Goodbye,";
  const [announced, setAnnounced] = useState(false);
  const [still, setStill] = useState(
    () => window.matchMedia(reducedMotion).matches || window.matchMedia(staticSheet).matches,
  );
  const complete = useEffectEvent(onComplete);

  useEffect(() => {
    // Mount the empty live region before announcing the result, without moving focus.
    const frame = window.requestAnimationFrame(() => setAnnounced(true));
    // Once the sheets have been put away, a second change must not replay the opening.
    const contrast = window.matchMedia(staticSheet);
    const stopTurning = () => setStill(true);
    if (!contrast.matches) contrast.addEventListener("change", stopTurning, { once: true });
    const motion = window.matchMedia(reducedMotion);
    const timer = window.setTimeout(() => complete(), motion.matches ? 100 : 4_000);
    const shorten = () => {
      window.clearTimeout(timer);
      complete();
    };
    if (!motion.matches) motion.addEventListener("change", shorten, { once: true });
    return () => {
      window.cancelAnimationFrame(frame);
      contrast.removeEventListener("change", stopTurning);
      window.clearTimeout(timer);
      motion.removeEventListener("change", shorten);
    };
  }, []);

  return (
    <main
      className={`${book.binding} ${book.volume} ${styles.transition}`}
      data-session={action}
      data-still={still || undefined}
      aria-label={result}
    >
      <output className={common.visuallyHidden} aria-atomic="true">
        {announced && result}
      </output>
      <div className={styles.sheet}>
        <ArchiveSeal className={styles.imprint} />
        <h1 className={styles.greeting} lang="en" aria-label={`${greeting} Sensei.`}>
          <span>{greeting}</span> <span>Sensei.</span>
        </h1>
        <BookIndex className={styles.rules} />
      </div>
      <div className={`${book.spread} ${styles.spread}`} aria-hidden="true">
        <span className={styles.paper}>
          <span />
        </span>
        <BookCover leavesClassName={styles.pages} />
      </div>
    </main>
  );
}
