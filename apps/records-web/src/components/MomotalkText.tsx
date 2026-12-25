import { useEffect, useLayoutEffect, useRef, useState } from "react";

import styles from "../styles/momotalk.module.css";

const highlightName = "momotalk-unread";

// Keep a single text run while typing. Splitting between Japanese punctuation
// and the following glyph can change both kerning and the previous line break.
export function MomotalkText({ text, end }: { readonly text: string; readonly end: number }) {
  const line = useRef<HTMLSpanElement>(null);
  const reveal = useRef<((offset: number) => void) | null>(null);
  const [forced, setForced] = useState(() => window.matchMedia("(forced-colors: active)").matches);
  const supported =
    !forced &&
    typeof Highlight !== "undefined" &&
    "highlights" in CSS &&
    CSS.supports("selector(::highlight(momotalk-unread))");

  useEffect(() => {
    const query = window.matchMedia("(forced-colors: active)");
    const change = () => setForced(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);

  useLayoutEffect(() => {
    const element = line.current;
    const node = element?.firstChild;
    if (!supported || !element || !(node instanceof Text)) return;
    const hidden = new Range();
    hidden.selectNodeContents(node);
    const visible = new Range();
    visible.setStart(node, 0);
    const mask = CSS.highlights.get(highlightName) ?? new Highlight();
    mask.add(hidden);
    CSS.highlights.set(highlightName, mask);

    // Only grow the bubble to the last revealed line, also after a resize or a late font.
    const fit = () => {
      const boxes = visible.getClientRects();
      if (!boxes.length) return;
      const leading = parseFloat(getComputedStyle(element).lineHeight);
      const extraLines = Math.round((boxes[boxes.length - 1].top - boxes[0].top) / leading);
      const limit = Math.max(0, extraLines) + 1 + "lh";
      if (element.style.maxBlockSize !== limit) element.style.maxBlockSize = limit;
    };
    reveal.current = (offset) => {
      hidden.setStart(node, offset);
      visible.setEnd(node, offset);
      fit();
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => {
      observer.disconnect();
      reveal.current = null;
      mask.delete(hidden);
      if (!mask.size) CSS.highlights.delete(highlightName);
    };
  }, [text, supported]);

  useLayoutEffect(() => {
    reveal.current?.(end);
  }, [end, text, supported]);

  if (!supported)
    return (
      <>
        <span className={styles.revealed}>{text.slice(0, end)}</span>
        <span className={styles.unrevealed}>{text.slice(end)}</span>
      </>
    );
  return (
    <span ref={line} className={styles.line} data-revealing="">
      {text}
    </span>
  );
}
