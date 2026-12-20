import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MemorialMemorySummary } from "../api/types";
import { revisionDateParts } from "../lib/dateTime";
import { memorialParticipants } from "../lib/memorialParticipants";
import { participantPortraits } from "../lib/victoryPortrait";
import { MemorialIcon } from "./MemorialIcon";
import common from "../styles/memorial.module.css";
import styles from "../styles/memorialHistory.module.css";

interface HistoryProps {
  readonly memories: readonly MemorialMemorySummary[];
  readonly current: MemorialMemorySummary;
  readonly onSelect: (cycle: number) => void;
}

// 30件なら一続きで読める。長期利用でも数千件分の画像・操作を一度に作らない。
const RANGE_SIZE = 50;
const initialFilters = { participant: "", month: "", cycle: "", oldestFirst: false };

function MemoryRow({
  item,
  active,
  onSelect,
}: {
  readonly item: MemorialMemorySummary;
  readonly active: boolean;
  readonly onSelect?: (cycle: number) => void;
}) {
  const person = memorialParticipants[item.participant];
  const { month, day, time } = revisionDateParts(item.generatedAt);
  const label = (
    <>
      <span className={styles.cycle}>{item.cycle}回目</span>
      <img
        width="44"
        height="44"
        alt=""
        src={participantPortraits[item.participant].url ?? undefined}
      />
      <strong>{person.name}</strong>
      <time dateTime={item.generatedAt}>
        <span className={common.sr}>完成日 </span>
        {month}
        {day}
        <span className={common.sr}> {time}（日本時間）</span>
      </time>
      {active ? (
        <span className={styles.mark}>
          <MemorialIcon kind="check" />
          表示中
        </span>
      ) : (
        <MemorialIcon kind="next" />
      )}
    </>
  );
  return (
    <li data-tone={person.color} data-long={item.cycle >= 10000 || undefined}>
      {onSelect ? (
        <button
          className={styles.row}
          type="button"
          aria-current={active || undefined}
          onKeyDown={moveInList}
          onClick={() => onSelect(item.cycle)}
        >
          {label}
        </button>
      ) : (
        <div className={styles.row} aria-current="true">
          {label}
        </div>
      )}
    </li>
  );
}

// 照会の必要な作品は決定時だけ開く。フォーカス移動や絞り込みは要約で完結する。
function moveInList(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const list = event.currentTarget.closest("ol");
  if (!list) return;
  const rows = Array.from(list.querySelectorAll("button"));
  const index = rows.indexOf(event.currentTarget);
  let next: number;
  switch (event.key) {
    case "Home":
      next = 0;
      break;
    case "End":
      next = rows.length - 1;
      break;
    case "ArrowUp":
      next = index - 1;
      break;
    case "ArrowDown":
      next = index + 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  rows[next]?.focus();
}

function Directory({
  memories,
  current,
  onSelect,
  filters,
  update,
  close,
}: HistoryProps & {
  readonly filters: typeof initialFilters;
  readonly update: (value: typeof initialFilters) => void;
  readonly close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const index = useMemo(
    () =>
      memories.map((item) => ({
        item,
        month: revisionDateParts(item.generatedAt).month,
      })),
    [memories],
  );
  const months = [...new Set(index.map((i) => i.month))].reverse();
  const participants = [...new Set(memories.map((m) => m.participant))].sort();
  const number = filters.cycle
    .normalize("NFKC")
    .trim()
    .replace(/回目?$/u, "")
    .replace(/^0+(?=\d)/u, "");
  const matches = index.filter(
    ({ item, month }) =>
      (!filters.participant || item.participant === filters.participant) &&
      (!filters.month || month === filters.month) &&
      (!filters.cycle.trim() || String(item.cycle) === number),
  );
  if (!filters.oldestFirst) matches.reverse();
  const [start, setStart] = useState(() =>
    Math.max(
      0,
      Math.floor(matches.findIndex(({ item }) => item.cycle === current.cycle) / RANGE_SIZE) *
        RANGE_SIZE,
    ),
  );
  const visible = matches.slice(start, start + RANGE_SIZE);
  const change = (patch: Partial<typeof initialFilters>) => {
    update({ ...filters, ...patch });
    setStart(0);
    if (list.current) list.current.scrollTop = 0;
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    closeButton.current?.focus({ preventScroll: true });
    // 拡大してダイアログ全体をスクロールする場合も、閉じる操作と検索欄を先頭に残す。
    const results = list.current;
    const selected = results?.querySelector<HTMLElement>('[aria-current="true"]');
    if (results && selected && results.scrollHeight > results.clientHeight) {
      results.scrollTop =
        selected.getBoundingClientRect().top -
        results.getBoundingClientRect().top -
        (results.clientHeight - selected.offsetHeight) / 2;
    }
    return () => el.close();
  }, []);
  const select = (cycle: number) => {
    close();
    onSelect(cycle);
  };
  const label =
    matches.length === memories.length
      ? "全" + matches.length + "件"
      : matches.length + "件 / 全" + memories.length + "件";
  return (
    <dialog
      ref={dialog}
      className={styles.directory}
      aria-labelledby="memory-directory-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className={styles.sheet}>
        <header>
          <h2 id="memory-directory-title">これまでの思い出</h2>
          <button ref={closeButton} className={common.quiet} type="button" onClick={close}>
            <MemorialIcon kind="close" />
            閉じる
          </button>
        </header>
        {memories.length > 5 && (
          <div className={styles.filters}>
            <label>
              相手
              <select
                value={filters.participant}
                onChange={(e) => change({ participant: e.target.value })}
              >
                <option value="">すべて</option>
                {participants.map((slot) => (
                  <option value={slot} key={slot}>
                    {memorialParticipants[slot].name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              完成年月
              <select value={filters.month} onChange={(e) => change({ month: e.target.value })}>
                <option value="">すべて</option>
                {months.map((month) => (
                  <option key={month}>{month}</option>
                ))}
              </select>
            </label>
            <label>
              回数
              <input
                type="search"
                inputMode="numeric"
                autoComplete="off"
                maxLength={16}
                value={filters.cycle}
                onChange={(e) => change({ cycle: e.target.value })}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.nativeEvent.isComposing &&
                    !event.repeat &&
                    number &&
                    matches.length === 1
                  ) {
                    event.preventDefault();
                    select(matches[0]!.item.cycle);
                  }
                }}
              />
            </label>
            <button type="button" className={common.quiet} onClick={() => change(initialFilters)}>
              条件をクリア
            </button>
          </div>
        )}
        <div className={styles.summary}>
          <output>{label}</output>
          {matches.length > RANGE_SIZE && (
            <select
              aria-label="表示範囲"
              value={start}
              onChange={(e) => {
                setStart(Number(e.target.value));
                if (list.current) list.current.scrollTop = 0;
              }}
            >
              {Array.from({ length: Math.ceil(matches.length / RANGE_SIZE) }, (_, i) => {
                const from = i * RANGE_SIZE;
                return (
                  <option value={from} key={from}>
                    {from + 1}〜{Math.min(matches.length, from + RANGE_SIZE)}件目
                  </option>
                );
              })}
            </select>
          )}
          {memories.length > 5 && (
            <button
              className={common.quiet}
              type="button"
              disabled={matches.length < 2}
              onClick={() => change({ oldestFirst: !filters.oldestFirst })}
            >
              {filters.oldestFirst ? "新しい順にする" : "古い順にする"}
            </button>
          )}
        </div>
        {matches.length === 0 ? (
          <p className={styles.empty}>条件に合う思い出はありません。</p>
        ) : (
          <ol
            className={styles.results}
            ref={list}
            aria-label={filters.oldestFirst ? "古い順" : "新しい順"}
          >
            {visible.map(({ item }) => (
              <MemoryRow
                key={item.cycle}
                item={item}
                active={item.cycle === current.cycle}
                onSelect={select}
              />
            ))}
          </ol>
        )}
      </div>
    </dialog>
  );
}

export function MemorialHistory({ memories, current, onSelect }: HistoryProps) {
  const [open, setOpen] = useState(false);
  const [filters, setFilters] = useState(initialFilters);
  const selected = memories.indexOf(current);
  const end = Math.min(memories.length, Math.max(3, selected + 2));
  const nearby = memories.slice(Math.max(0, end - 3), end).reverse();
  const latest = memories.at(-1)!;
  if (memories.length < 2) return null;
  return (
    <nav className={styles.history} aria-label="メモリアル履歴">
      <header>
        <h2>これまでの思い出</h2>
        {current.cycle !== latest.cycle && (
          <button
            className={common.quiet + " " + styles.latest}
            type="button"
            onClick={() => onSelect(latest.cycle)}
          >
            最新へ
          </button>
        )}
        <button
          type="button"
          aria-haspopup="dialog"
          className={common.quiet + " " + styles.browse}
          data-short={memories.length <= 3 || undefined}
          onClick={() => setOpen(true)}
        >
          <MemorialIcon kind="list" />
          一覧から探す（全{memories.length}件）
        </button>
      </header>
      <ol className={styles.nearby}>
        {nearby.map((item) => (
          <MemoryRow
            key={item.cycle}
            item={item}
            active={item === current}
            onSelect={item === current ? undefined : onSelect}
          />
        ))}
      </ol>
      {open && (
        <Directory
          memories={memories}
          current={current}
          onSelect={onSelect}
          filters={filters}
          update={setFilters}
          close={() => setOpen(false)}
        />
      )}
    </nav>
  );
}
