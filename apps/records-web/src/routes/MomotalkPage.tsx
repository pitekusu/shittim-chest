import { useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { getMomotalkRoom, getMomotalkRooms, getMomotalkWeeks } from "../api/momotalk";
import { Avatar } from "../components/Avatar";
import { ErrorPanel } from "../components/ErrorPanel";
import { Conversation } from "../components/MomotalkConversation";
import { Peach, RoomMark, TalkIcon } from "../components/MomotalkIcons";
import { WeekPicker } from "../components/MomotalkWeekPicker";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { participantPortraits } from "../lib/victoryPortrait";
import common from "../styles/common.module.css";
import styles from "../styles/momotalk.module.css";

const STATES = { preparing: "準備中", failed: "生成失敗" };
const nameSegments = new Intl.Segmenter("ja", { granularity: "grapheme" });
const byName = new Intl.Collator("ja", { numeric: true });

function normalizeName(text: string) {
  return text.normalize("NFKC").toLocaleLowerCase("ja").trim();
}

function HowTo() {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        className={styles.help}
        aria-haspopup="dialog"
        aria-label="モモトークの見方"
        type="button"
        onClick={() => dialog.current?.showModal()}
      >
        <span aria-hidden="true">?</span>
      </button>
      <dialog aria-labelledby="momotalk-about" className={styles.guide} ref={dialog}>
        <header>
          <h2 id="momotalk-about">モモトークの見方</h2>
          <button type="button" onClick={() => dialog.current?.close()} aria-label="閉じる">
            <TalkIcon name="close" />
          </button>
        </header>
        <p>毎週日曜20時に、3人の会話が届きます。日付と質問者を選ぶと、その週の会話が始まります。</p>
        <p>
          人のマークで質問者を名前から探せます。会話の最後に届いた写真は、選ぶと大きくなります。
        </p>
        <p>ハートは、週の集計で親愛度が最も高かった話し手の目印です。</p>
      </dialog>
    </>
  );
}

function Welcome({ empty }: { readonly empty: boolean }) {
  return (
    <section className={styles.welcome} aria-label="会話を選択">
      <div className={styles.cast} aria-hidden="true">
        {Object.entries(participantPortraits).map(([slot, portrait]) => (
          <span key={slot} data-participant={slot}>
            <img
              src={portrait.url ?? undefined}
              alt=""
              width="256"
              height="256"
              draggable={false}
            />
          </span>
        ))}
      </div>
      <h2>{empty ? "この週の会話はありません" : "質問者を選んでください"}</h2>
    </section>
  );
}

export default function MomotalkPage() {
  const [chosenWeek, setChosenWeek] = useState<string | null>(null);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [order, setOrder] = useState("default");
  const [search, setSearch] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState("");
  const composingSearch = useRef(false);
  const [preview, setPreview] = useState("");
  const searchField = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const selectedRoom = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  function returnToList() {
    setRoomId(null);
    setPreview("");
    requestAnimationFrame(() => {
      const origin = selectedRoom.current;
      if (origin?.isConnected) origin.focus();
      else (searchField.current ?? searchButton.current)?.focus();
    });
  }

  function editSearch(value: string) {
    setSearchDraft(value);
    if (composingSearch.current || value === search) return;
    setSearch(value);
    if (list.current) list.current.scrollTop = 0;
  }

  function resetSearch(open: boolean) {
    composingSearch.current = false;
    setSearchDraft("");
    setSearch(open ? "" : null);
    if (list.current) list.current.scrollTop = 0;
  }

  function toggleSearch(open: boolean) {
    resetSearch(open);
    requestAnimationFrame(() => (open ? searchField : searchButton).current?.focus());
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
  const rooms = useMemo(
    () => roomsQuery.data?.pages.flatMap((page) => page.rooms) ?? [],
    [roomsQuery.data],
  );
  const roomQuery = useQuery({
    queryKey: ["momotalk", "room", weekId, roomId],
    enabled: Boolean(weekId && roomId),
    queryFn: ({ signal }) => getMomotalkRoom(weekId ?? "", roomId ?? "", signal),
    refetchInterval: 60_000,
  });
  useAuthenticationRecovery(weeksQuery.error);
  useAuthenticationRecovery(roomsQuery.error);
  useAuthenticationRecovery(roomQuery.error);

  const catalog = useMemo(() => {
    if (search !== null) {
      const term = normalizeName(search);
      return rooms
        .filter((room) => normalizeName(room.requester.displayName).includes(term))
        .sort((a, b) => byName.compare(a.requester.displayName, b.requester.displayName));
    }
    if (order === "name")
      return rooms.toSorted((a, b) =>
        byName.compare(a.requester.displayName, b.requester.displayName),
      );
    if (order === "count") return rooms.toSorted((a, b) => b.questionCount - a.questionCount);
    return rooms;
  }, [rooms, order, search]);
  const loading = weeksQuery.isPending || Boolean(weekId && roomsQuery.isPending);
  const noRooms = !loading && !weeksQuery.error && !roomsQuery.error && !rooms.length;
  const hasMore = roomsQuery.hasNextPage;

  return (
    <section
      className={styles.page}
      data-room-open={Boolean(roomId)}
      data-route-motion-ready={weeksQuery.isPending ? undefined : ""}
    >
      <div className={styles.window}>
        <header className={styles.heading}>
          <h1 tabIndex={-1}>
            <Peach />
            <span lang="en" aria-hidden="true">
              MomoTalk
            </span>
            <span className={common.visuallyHidden}>モモトーク</span>
          </h1>
          <HowTo />
          <p className={styles.issueDate}>毎週日曜20時に更新</p>
          {weekId && (
            <WeekPicker
              weeks={weeks}
              value={weekId}
              onChange={(week) => {
                setChosenWeek(week);
                if (week === weekId) return;
                setRoomId(null);
                setPreview("");
                resetSearch(false);
              }}
              hasMore={weeksQuery.hasNextPage}
              loadingMore={weeksQuery.isFetchingNextPage}
              loadError={weeksQuery.isFetchNextPageError}
              onLoadMore={() => void weeksQuery.fetchNextPage()}
            />
          )}
          {roomId && (
            <button
              type="button"
              className={styles.exit}
              aria-label="一覧へ戻る"
              title="一覧へ戻る"
              onClick={returnToList}
            >
              <TalkIcon name="close" />
            </button>
          )}
        </header>
        {weeksQuery.error && !weeksQuery.isFetchNextPageError && (
          <div className={styles.panelError}>
            <ErrorPanel
              titleAs="h3"
              title="会話の週を読み込めません"
              message="読み込み済みの会話は引き続き読めます。時間をおいて、もう一度お試しください。"
              onRetry={() => void weeksQuery.refetch()}
            />
          </div>
        )}
        <div className={styles.spread}>
          <aside className={styles.contacts} aria-label="質問者一覧">
            <fieldset className={styles.tray} aria-label="一覧の表示">
              <button
                ref={searchButton}
                type="button"
                onClick={() => toggleSearch(true)}
                title="名前で探す"
                aria-label="名前で探す"
                aria-pressed={search !== null}
              >
                <RoomMark find />
              </button>
              <button
                type="button"
                onClick={() => resetSearch(false)}
                title="トーク一覧"
                aria-label="トーク一覧"
                aria-pressed={search === null}
              >
                <RoomMark />
              </button>
            </fieldset>
            <div className={styles.catalog}>
              <div className={styles.catalogHeading}>
                {search !== null ? (
                  <div className={styles.find}>
                    <TalkIcon name="search" />
                    <input
                      ref={searchField}
                      aria-label="質問者名"
                      placeholder="質問者名で探す"
                      type="search"
                      value={searchDraft}
                      onChange={(event) => editSearch(event.currentTarget.value)}
                      onCompositionStart={() => {
                        composingSearch.current = true;
                      }}
                      onCompositionEnd={(event) => {
                        composingSearch.current = false;
                        editSearch(event.currentTarget.value);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                        if (!composingSearch.current && !searchDraft) toggleSearch(false);
                      }}
                    />
                    <button
                      type="button"
                      aria-label="検索を閉じる"
                      onClick={() => toggleSearch(false)}
                    >
                      <TalkIcon name="close" />
                    </button>
                  </div>
                ) : (
                  <>
                    <h2>
                      質問者
                      <span>
                        （{rooms.length}
                        {hasMore && "人以上"}）
                      </span>
                    </h2>
                    <div className={styles.order}>
                      <TalkIcon name="order" />
                      <select
                        value={order}
                        aria-label="質問者の並び順"
                        onChange={(event) => {
                          setOrder(event.currentTarget.value);
                          if (list.current) list.current.scrollTop = 0;
                        }}
                      >
                        <option value="default">標準順</option>
                        <option value="name">名前順</option>
                        <option value="count">質問数順</option>
                      </select>
                    </div>
                  </>
                )}
              </div>
              <div ref={list} className={styles.scrollList}>
                {roomsQuery.error && (
                  <div className={styles.panelError}>
                    <ErrorPanel
                      titleAs="h3"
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
                {loading && (
                  <output className={styles.empty}>
                    会話を読み込んでいます
                    <span className={styles.typing}>
                      <i />
                      <i />
                      <i />
                    </span>
                  </output>
                )}
                {noRooms && (
                  <p className={styles.empty}>
                    {weekId
                      ? "この週の会話はまだありません。別の週を選んでみてください。"
                      : "最初のモモトークは日曜日20時に届きます。"}
                  </p>
                )}
                {hasMore && (search !== null || order !== "default") && (
                  <p className={styles.scope}>読み込み済みの{rooms.length}人が対象です。</p>
                )}
                {search !== null && rooms.length > 0 && (
                  <output className={catalog.length ? common.visuallyHidden : styles.empty}>
                    {catalog.length
                      ? catalog.length + "人が見つかりました。"
                      : "該当する質問者はいません。"}
                  </output>
                )}
                <ul>
                  {catalog.map((room) => {
                    const { requester, state } = room;
                    const current = room.roomId === roomId;
                    const excerpt = current && preview;
                    return (
                      <li key={room.roomId}>
                        <button
                          type="button"
                          aria-current={current ? "true" : undefined}
                          data-preview={excerpt ? true : undefined}
                          onClick={(event) => {
                            if (current) {
                              title.current?.focus({ preventScroll: true });
                              return;
                            }
                            selectedRoom.current = event.currentTarget;
                            setChosenWeek(weekId ?? null);
                            setPreview("");
                            setRoomId(room.roomId);
                          }}
                        >
                          <span className={styles.requester} aria-hidden="true">
                            <Avatar
                              avatar={requester.avatar}
                              fallbackText={
                                nameSegments.segment(requester.displayName.trim()).containing(0)
                                  ?.segment
                              }
                            />
                          </span>
                          <bdi>{requester.displayName}</bdi>
                          {excerpt && (
                            <span aria-hidden="true" className={styles.roomPreview}>
                              {excerpt}
                            </span>
                          )}
                          <span className={styles.requestCount} data-state={state}>
                            {state === "ready" ? (
                              <>
                                質問 <span>{room.questionCount}回</span>
                              </>
                            ) : (
                              STATES[state]
                            )}
                          </span>
                          <TalkIcon name="next" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {hasMore && !roomsQuery.isFetchNextPageError && (
                  <button
                    type="button"
                    className={styles.contactsLoadMore}
                    disabled={roomsQuery.isFetchingNextPage}
                    onClick={() => void roomsQuery.fetchNextPage()}
                  >
                    {roomsQuery.isFetchingNextPage ? "読み込み中…" : "もっと見る"}
                  </button>
                )}
              </div>
            </div>
          </aside>
          <div className={styles.conversationPane}>
            {roomId && roomQuery.error && (
              <div className={styles.panelError}>
                <ErrorPanel
                  titleAs="h3"
                  title="会話を読み込めません"
                  message="他の質問者や、過去の週の会話も選べます。"
                  onRetry={() => void roomQuery.refetch()}
                />
              </div>
            )}
            {roomId ? (
              roomQuery.data ? (
                <Conversation
                  key={weekId + "/" + roomId}
                  data={roomQuery.data}
                  title={title}
                  onBack={returnToList}
                  onPreview={setPreview}
                />
              ) : (
                <section className={styles.welcome} aria-label="会話を読み込み中">
                  <button type="button" className={styles.back} onClick={returnToList}>
                    一覧へ戻る
                  </button>
                  {!roomQuery.error && <output>会話を読み込んでいます</output>}
                </section>
              )
            ) : (
              <Welcome empty={noRooms} />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
