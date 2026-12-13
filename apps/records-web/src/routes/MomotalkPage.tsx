import { useRef, useState, type KeyboardEvent } from "react";
import { Popover } from "@base-ui/react/popover";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import {
  getMomotalkRoom,
  getMomotalkRooms,
  getMomotalkWeeks,
  type MomotalkWeek,
} from "../api/momotalk";
import { Avatar } from "../components/Avatar";
import { Conversation, TalkIcon } from "../components/MomotalkConversation";
import { ErrorPanel } from "../components/ErrorPanel";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { participantPortraits } from "../lib/victoryPortrait";
import common from "../styles/common.module.css";
import styles from "../styles/momotalk.module.css";

const STATES = { preparing: "準備中", failed: "生成できませんでした" };
const nameSegments = new Intl.Segmenter("ja", { granularity: "grapheme" });
const year = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric" });
const monthDay = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "long",
  day: "numeric",
});

function WeekDate({ week }: { readonly week: MomotalkWeek }) {
  const date = new Date(week.publishAt);
  return (
    <time className={styles.weekDate} dateTime={week.publishAt}>
      <span>{year.format(date)}</span>
      <wbr />
      <span>{monthDay.format(date)}の週</span>
    </time>
  );
}

function WeekPicker({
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
  const options = useRef<(HTMLButtonElement | null)[]>([]);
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
          aria-controls="momotalk-week-menu"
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
            id="momotalk-week-menu"
            className={styles.weekMenu}
            data-instant={instant}
            initialFocus={() => options.current[selectedIndex] ?? true}
            finalFocus={trigger}
            aria-label="会話の週を選択"
          >
            <Popover.Title className={styles.weekMenuHeading}>会話の週を選択</Popover.Title>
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
                  {index === 0 && <span className={styles.weekLatest}>最新</span>}
                  {week.weekId === value && (
                    <span className={styles.weekCheck} aria-hidden="true">
                      <TalkIcon name="check" />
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
                onClick={onLoadMore}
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

function CoverArt() {
  return (
    <div className={styles.coverArt} aria-hidden="true">
      <div className={styles.portraits}>
        <svg className={styles.speech} viewBox="0 0 90 68" fill="none">
          <path d="M0 28Q0 1 43 1q44 0 44 27 0 25-42 26L25 66l3-13Q0 49 0 28" fill="currentColor" />
          <path fill="white" d="m19 27 6-6 6 6-6 6zm18 0 6-6 6 6-6 6zm18 0 6-6 6 6-6 6z" />
        </svg>
        {Object.entries(participantPortraits).map(([slot, portrait]) => (
          <span key={slot} data-participant={slot}>
            <img src={portrait.url ?? undefined} alt="" width="256" height="256" />
          </span>
        ))}
      </div>
    </div>
  );
}

export default function MomotalkPage() {
  const [chosenWeek, setChosenWeek] = useState<string | null>(null);
  const [roomId, setRoomId] = useState<string | null>(null);
  const selectedRoom = useRef<HTMLButtonElement>(null);
  function returnToList() {
    setRoomId(null);
    requestAnimationFrame(() => selectedRoom.current?.focus());
  }
  const weeksQuery = useInfiniteQuery({
    queryKey: ["momotalk", "weeks"],
    queryFn: ({ pageParam, signal }) => getMomotalkWeeks(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 60_000,
  });
  const weeks = weeksQuery.data?.pages.flatMap((page) => page.weeks) ?? [];
  const weekId = chosenWeek ?? weeks[0]?.weekId;
  const roomsQuery = useInfiniteQuery({
    queryKey: ["momotalk", "rooms", weekId],
    enabled: Boolean(weekId),
    queryFn: ({ pageParam, signal }) => getMomotalkRooms(weekId ?? "", pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 60_000,
  });
  const rooms = roomsQuery.data?.pages.flatMap((page) => page.rooms) ?? [];
  const roomQuery = useQuery({
    queryKey: ["momotalk", "room", weekId, roomId],
    enabled: Boolean(weekId && roomId),
    queryFn: ({ signal }) => getMomotalkRoom(weekId ?? "", roomId ?? "", signal),
    refetchInterval: 60_000,
  });
  useAuthenticationRecovery(weeksQuery.error);
  useAuthenticationRecovery(roomsQuery.error);
  useAuthenticationRecovery(roomQuery.error);

  return (
    <section
      className={styles.page}
      data-route-motion-ready={weeksQuery.isPending ? undefined : ""}
    >
      <header className={styles.heading}>
        <h1 tabIndex={-1}>
          <svg viewBox="0 0 48 44" width="42" height="39" fill="none" aria-hidden="true">
            <path d="M13 15h29q5 0 5 5v21l-8-5H17q-4 0-4-5z" fill="#46c9e9" />
            <path d="M2 12Q2 3 11 3h16q10 0 10 10v7q0 9-9 9H12L2 36z" fill="#ff718f" />
            <path d="M7 16l3-3 3 3-3 3zm9 0 3-3 3 3-3 3zm9 0 3-3 3 3-3 3z" fill="white" />
          </svg>
          モモトーク
        </h1>
        {weekId && (
          <WeekPicker
            weeks={weeks}
            value={weekId}
            onChange={(week) => {
              setChosenWeek(week);
              if (week !== weekId) setRoomId(null);
            }}
            hasMore={Boolean(weeksQuery.hasNextPage)}
            loadingMore={weeksQuery.isFetchingNextPage}
            loadError={weeksQuery.isFetchNextPageError}
            onLoadMore={() => void weeksQuery.fetchNextPage()}
          />
        )}
      </header>
      {weeksQuery.error && !weeksQuery.isFetchNextPageError && (
        <div className={styles.panelError}>
          <ErrorPanel
            title="会話の週を読み込めません"
            message="読み込み済みの会話は引き続き読めます。時間をおいて、もう一度お試しください。"
            onRetry={() => void weeksQuery.refetch()}
          />
        </div>
      )}
      <div className={styles.workspace} data-room-open={Boolean(roomId)}>
        <aside className={styles.contacts} aria-label="質問者一覧">
          <CoverArt />
          <div className={styles.contactsHeading}>
            <h2>質問者</h2>
            <span>
              {rooms.length}人{roomsQuery.hasNextPage && "以上"}
            </span>
          </div>
          {roomsQuery.error && (
            <div className={styles.panelError}>
              <ErrorPanel
                title={
                  roomsQuery.isFetchNextPageError
                    ? "質問者の続きを読み込めません"
                    : "質問者一覧を読み込めません"
                }
                message="表示中の会話は引き続き読めます。"
                onRetry={() => {
                  if (roomsQuery.isFetchNextPageError) void roomsQuery.fetchNextPage();
                  else void roomsQuery.refetch();
                }}
              />
            </div>
          )}
          {(weeksQuery.isPending || (weekId && roomsQuery.isPending)) && (
            <output className={styles.empty}>
              会話を読み込んでいます
              <span className={styles.typing}>
                <i />
                <i />
                <i />
              </span>
            </output>
          )}
          {!weeksQuery.isPending && weeks.length === 0 && !weeksQuery.error && (
            <p className={styles.empty}>最初のモモトークは日曜日20時に届きます。</p>
          )}
          {weekId && !roomsQuery.isPending && !roomsQuery.error && rooms.length === 0 && (
            <p className={styles.empty}>
              この週の会話はまだありません。別の週を選んでみてください。
            </p>
          )}
          <ul>
            {rooms.map((room) => (
              <li key={room.roomId}>
                <button
                  type="button"
                  aria-current={roomId === room.roomId ? "true" : undefined}
                  onClick={(event) => {
                    selectedRoom.current = event.currentTarget;
                    setChosenWeek(weekId ?? null);
                    setRoomId(room.roomId);
                  }}
                >
                  <span className={styles.requester} aria-hidden="true">
                    <Avatar
                      avatar={room.requester.avatar}
                      fallbackText={
                        nameSegments.segment(room.requester.displayName.trim()).containing(0)
                          ?.segment
                      }
                    />
                  </span>
                  <span>
                    <strong>{room.requester.displayName}</strong>
                    <small data-state={room.state}>
                      {room.state === "ready" ? `質問 ${room.questionCount}回` : STATES[room.state]}
                    </small>
                  </span>
                  <TalkIcon name="next" />
                </button>
              </li>
            ))}
          </ul>
          {roomsQuery.hasNextPage && !roomsQuery.isFetchNextPageError && (
            <button
              type="button"
              className={styles.contactsLoadMore}
              disabled={roomsQuery.isFetchingNextPage}
              onClick={() => void roomsQuery.fetchNextPage()}
            >
              もっと見る
            </button>
          )}
        </aside>
        <div className={styles.conversationPane}>
          {roomId && roomQuery.error && (
            <div className={styles.panelError}>
              <ErrorPanel
                title="会話を読み込めません"
                message="他の質問者や、過去の週の会話も選べます。"
                onRetry={() => void roomQuery.refetch()}
              />
            </div>
          )}
          {roomId && roomQuery.data ? (
            <Conversation key={`${weekId}/${roomId}`} data={roomQuery.data} onBack={returnToList} />
          ) : (
            <section className={styles.welcome} aria-label="会話を選択">
              {roomId ? (
                <>
                  <button type="button" className={styles.back} onClick={returnToList}>
                    一覧へ戻る
                  </button>
                  {!roomQuery.error && <output>会話を読み込んでいます</output>}
                </>
              ) : (
                <>
                  <CoverArt />
                  <div className={styles.invitation}>
                    {(rooms.length > 0 || (weekId && roomsQuery.isPending)) && (
                      <h2>質問者を選択してください。</h2>
                    )}
                    <p>毎週日曜20時に更新</p>
                  </div>
                </>
              )}
            </section>
          )}
        </div>
      </div>
    </section>
  );
}
