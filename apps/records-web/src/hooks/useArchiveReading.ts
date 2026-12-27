import { useLayoutEffect, useRef } from "react";

import type { RecordListItem } from "../api/types";

// The clock already contains the completion time in Tokyo, regardless of the reader's time zone.
export function archiveLight(time: string) {
  const hour = Number(time.slice(0, 2));
  const period = hour < 5 || hour >= 19 ? "night" : hour < 9 ? "dawn" : hour < 16 ? "noon" : "dusk";
  return { period, shift: hour % 2 === 0 ? "" : undefined };
}

function readingRow(rows: NodeListOf<HTMLElement>) {
  if (window.scrollY <= 0) return rows[0];
  if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2)
    return rows[rows.length - 1];

  // Only measure after scrolling settles. Earlier pages remain mounted for back navigation.
  const line = Math.min(window.innerHeight * 0.38, 426);
  let start = 0;
  let end = rows.length - 1;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (rows[middle]!.getBoundingClientRect().bottom > line) end = middle;
    else start = middle + 1;
  }
  return rows[start];
}

export function useArchiveReading(records: readonly RecordListItem[]) {
  const index = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = index.current;
    if (!root || !records.length) return;
    const rows = root.querySelectorAll<HTMLElement>("article[data-period]");
    let current = root.querySelector<HTMLElement>("[data-reading-row]");
    let pending: HTMLElement | null = null;
    let timer: number | undefined;
    let x: number | undefined;
    let y: number | undefined;
    const cancel = () => {
      window.clearTimeout(timer);
      pending = null;
    };

    // The two decorations follow the same row without re-rendering the entire archive.
    const mark = (row: HTMLElement | undefined) => {
      cancel();
      if (!row) return;
      if (current !== row) {
        current?.removeAttribute("data-reading-row");
        row.setAttribute("data-reading-row", "");
        current = row;
      }
      const day = row.closest<HTMLElement>("[data-sky]");
      if (day) {
        day.dataset.sky = row.dataset.period;
        day.toggleAttribute("data-shift", row.hasAttribute("data-shift"));
      }
    };
    const rowOf = (target: EventTarget | null) =>
      target instanceof Element ? target.closest<HTMLElement>("article[data-period]") : null;
    const focus = (event: FocusEvent) => mark(rowOf(event.target) ?? undefined);
    const pointer = (event: PointerEvent) => {
      if (event.pointerType === "touch" || (event.clientX === x && event.clientY === y)) return;
      x = event.clientX;
      y = event.clientY;
      const row = rowOf(event.target);
      if (pending === row) return;
      cancel();
      if (!row || row === current) return;
      pending = row;
      timer = window.setTimeout(() => mark(row), 42);
    };
    const leave = () => {
      if (pending) cancel();
      x = undefined;
      y = undefined;
    };
    const visible = (row: HTMLElement | null) => {
      if (!row) return;
      const box = row.getBoundingClientRect();
      return box.bottom > 72 && box.top < window.innerHeight - 72 ? row : undefined;
    };
    const focused = () => visible(rowOf(root.querySelector(":focus-visible")));
    const settle = () => mark(focused() ?? readingRow(rows));
    const scroll = () => {
      cancel();
      timer = window.setTimeout(settle, 85);
    };
    // Appending a page can happen before the last scroll event has settled.
    mark(focused() ?? visible(current) ?? readingRow(rows));
    root.addEventListener("focusin", focus);
    root.addEventListener("pointermove", pointer);
    root.addEventListener("pointerleave", leave);
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("resize", scroll);
    return () => {
      cancel();
      root.removeEventListener("focusin", focus);
      root.removeEventListener("pointermove", pointer);
      root.removeEventListener("pointerleave", leave);
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("resize", scroll);
    };
  }, [records]);
  return index;
}
