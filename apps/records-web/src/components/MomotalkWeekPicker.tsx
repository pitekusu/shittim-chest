import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Popover } from "@base-ui/react/popover";
import type { MomotalkWeek } from "../api/momotalk";
import common from "../styles/common.module.css";
import styles from "../styles/momotalk.module.css";
import { TalkIcon } from "./MomotalkIcons";

const publishDate = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "long",
  day: "numeric",
});

function WeekDate({ week }: { readonly week: MomotalkWeek }) {
  const parts = publishDate.formatToParts(new Date(week.publishAt));
  const { year, month, day } = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return (
    <time
      className={styles.weekDate}
      dateTime={week.publishAt}
      aria-label={`${year}年${month}月${day}日の週`}
    >
      <span>{year}年</span>
      <wbr />
      <span>
        {month}月<span>{day}日の週</span>
      </span>
    </time>
  );
}

export function WeekPicker({
  weeks,
  value,
  onChange,
  hasMore,
  loadingMore,
  loadError,
  onLoadMore,
}: {
  readonly weeks: readonly MomotalkWeek[];
  readonly value: string;
  readonly onChange: (weekId: string) => void;
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly loadError: boolean;
  readonly onLoadMore: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [popup, setPopup] = useState<HTMLDivElement | null>(null);
  const options = useRef<(HTMLButtonElement | null)[]>([]);
  useLayoutEffect(() => {
    if (!open || !popup || typeof ResizeObserver === "undefined") return;
    const size = new ResizeObserver(() => {
      const current = document.activeElement;
      if (current instanceof HTMLElement && popup.contains(current)) {
        current.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      }
    });
    size.observe(popup);
    return () => size.disconnect();
  }, [open, popup]);
  const firstOlder = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = firstOlder.current;
    if (index === null) return;
    if (open && weeks.length > index) options.current[index]?.focus();
    if (!open || loadError || weeks.length > index) firstOlder.current = null;
  }, [open, loadError, weeks.length]);
  const selectedIndex = Math.max(
    0,
    weeks.findIndex((week) => week.weekId === value),
  );
  const selected = weeks[selectedIndex];

  function moveOption(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number | undefined;
    if (event.key === "ArrowDown") next = Math.min(index + 1, weeks.length - 1);
    if (event.key === "ArrowUp") next = Math.max(index - 1, 0);
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = weeks.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    options.current[next]?.focus();
  }

  return (
    <Popover.Root
      modal
      open={open}
      onOpenChange={(next, details) => {
        setInstant(
          details.event.type.startsWith("key") ||
            ("detail" in details.event && details.event.detail === 0),
        );
        setOpen(next);
      }}
    >
      <div className={styles.weekPicker}>
        <span id="momotalk-week-label" className={common.visuallyHidden}>
          今週とこれまでの会話
        </span>
        <Popover.Trigger
          ref={trigger}
          className={styles.weekTrigger}
          type="button"
          aria-labelledby="momotalk-week-label momotalk-week-value"
          aria-expanded={open}
          aria-controls={open ? "momotalk-week-menu" : undefined}
          onKeyDown={(event) => {
            if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              event.preventDefault();
              setInstant(true);
              setOpen(true);
            }
          }}
        >
          <span className={styles.weekTriggerIcon} aria-hidden="true">
            <TalkIcon name="calendar" />
          </span>
          <span id="momotalk-week-value" className={styles.weekTriggerValue}>
            {selected ? <WeekDate week={selected} /> : "週を選択"}
          </span>
          <span className={styles.weekChevron} aria-hidden="true">
            <TalkIcon name="chevron" />
          </span>
        </Popover.Trigger>
      </div>
      <Popover.Portal>
        <Popover.Positioner
          className={styles.weekPositioner}
          sideOffset={8}
          align="end"
          collisionPadding={16}
        >
          <Popover.Popup
            ref={setPopup}
            id="momotalk-week-menu"
            className={styles.weekMenu}
            data-instant={instant}
            initialFocus={() => options.current[selectedIndex] ?? true}
            finalFocus={trigger}
            aria-label="会話の週を選択"
          >
            <div className={styles.weekBar}>
              <Popover.Title className={styles.weekMenuHeading}>会話の週を選択</Popover.Title>
              <Popover.Close className={styles.closeWeek} aria-label="週の選択を閉じる">
                <TalkIcon name="close" />
              </Popover.Close>
            </div>
            <div className={styles.weekOptions}>
              {weeks.map((week, index) => (
                <button
                  key={week.weekId}
                  ref={(node) => {
                    options.current[index] = node;
                  }}
                  type="button"
                  className={styles.weekOption}
                  aria-current={week.weekId === value ? "true" : undefined}
                  onKeyDown={(event) => moveOption(event, index)}
                  onClick={(event) => {
                    if (event.detail === 0) setInstant(true);
                    onChange(week.weekId);
                    setOpen(false);
                  }}
                >
                  <span className={styles.weekOptionDate}>
                    <WeekDate week={week} />
                  </span>
                  {(index === 0 || week.weekId === value) && (
                    <span className={styles.weekIndicator}>
                      {index === 0 && <span className={styles.weekLatest}>最新</span>}
                      {week.weekId === value && (
                        <span className={styles.weekCheck} aria-hidden="true">
                          <TalkIcon name="check" />
                        </span>
                      )}
                    </span>
                  )}
                </button>
              ))}
            </div>
            {loadError && (
              <p className={styles.weekLoadError} role="alert">
                以前の週を読み込めませんでした。
              </p>
            )}
            {(hasMore || loadError) && (
              <button
                type="button"
                className={styles.weekLoadMore}
                disabled={loadingMore}
                onClick={() => {
                  firstOlder.current = weeks.length;
                  onLoadMore();
                }}
              >
                {loadingMore
                  ? "読み込み中…"
                  : loadError
                    ? "以前の週をもう一度読み込む"
                    : "以前の週を読み込む"}
              </button>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
