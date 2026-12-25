import { infiniteQueryOptions, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";

import { getAffectionRankings, mergeAffectionRankingPages } from "../api/affectionRankings";
import { RecordsApiError } from "../api/http";
import {
  getRequesterAffectionRankings,
  REQUESTER_AFFECTION_PAGE_LIMIT,
} from "../api/requesterAffectionRankings";
import type {
  AffectionRankingEntry,
  ParticipantAffectionRanking,
  ParticipantSlot,
} from "../api/types";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { routeMotionDelay } from "../lib/routePresentation";
import { participantPortraits } from "../lib/victoryPortrait";
import common from "../styles/common.module.css";
import paper from "../styles/editorialPaper.module.css";
import styles from "../styles/rankings.module.css";
import motion from "../styles/routeMotion.module.css";
import { AffectionHearts } from "./AffectionHearts";
import { cues, RankingNumber, useRankingReveal } from "./RankingEntrance";
import {
  DisclosureMark,
  RankingError,
  RankingHeader,
  RankingName,
  RankingOptions,
  RankingPortrait,
  RankingTime,
} from "./RankingParts";

const views = [
  ["participants", "人格別"],
  ["requesters", "依頼者別"],
] as const;
const requesterOptions = infiniteQueryOptions({
  queryKey: ["affection-rankings", "requesters"],
  initialPageParam: undefined as string | undefined,
  queryFn: ({ pageParam, signal }) => getRequesterAffectionRankings(pageParam, signal),
  getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
});

function useRequesterRankings(active: boolean) {
  const [pageIndex, setPageIndex] = useState(0);
  const client = useQueryClient();
  const query = useInfiniteQuery({
    ...requesterOptions,
    enabled: active,
    // Reuse this immutable snapshot. Refetching every visited page on focus
    // would make request volume grow with the browsing history.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useAuthenticationRecovery(query.error);
  const pages = query.data?.pages;
  const currentIndex = Math.min(pageIndex, Math.max(0, (pages?.length ?? 1) - 1));
  const hasCachedNext = pages !== undefined && currentIndex + 1 < pages.length;

  async function restart() {
    if (query.isFetching) return;
    // Replace the snapshot only after the first page succeeds. Clearing the
    // cache up front would unmount the focused button and the current names.
    try {
      await client.fetchInfiniteQuery({ ...requesterOptions, staleTime: 0, pages: 1 });
      setPageIndex(0);
    } catch {
      // The same query observer renders the error alongside the previous page.
    }
  }

  async function nextPage() {
    if (query.isFetching) return;
    if (hasCachedNext) {
      setPageIndex(currentIndex + 1);
      return;
    }
    const result = await query.fetchNextPage();
    if (result.isSuccess && result.data.pages.length > currentIndex + 1) {
      setPageIndex(currentIndex + 1);
    }
  }

  return {
    query,
    page: pages?.[currentIndex],
    currentIndex,
    canAdvance: hasCachedNext || query.hasNextPage,
    pageFailed: !hasCachedNext && query.isFetchNextPageError,
    previousPage: () => {
      if (!query.isFetching) setPageIndex(currentIndex - 1);
    },
    nextPage,
    restart,
  };
}

function fillHearts(score: number, maxScore: number) {
  let previous = -1;
  return (figure: HTMLElement, progress: number) => {
    const points = Math.round(score * progress);
    const filled = Math.floor((points * figure.children.length) / maxScore);
    if (filled === previous) return;
    previous = filled;
    figure.querySelectorAll('[data-filled="true"]').forEach((heart, index) => {
      heart.toggleAttribute("data-waiting", index >= filled);
    });
  };
}

function AffectionRow({
  entry,
  participantName,
  requesterName,
  maxScore,
  portrait = false,
}: {
  readonly entry: AffectionRankingEntry;
  readonly participantName: string;
  readonly requesterName: string;
  readonly maxScore: number;
  readonly portrait?: boolean;
}) {
  const { rank, displayName, avatar, score, resetCount = 0 } = entry;
  const cue = cues.affection(rank);
  const reveal = useRankingReveal();
  return (
    <li
      value={rank}
      data-persona={portrait ? avatar.fallbackVariant : undefined}
      data-first={rank === 1}
      className={styles.heartRow}
    >
      <span className={paper.rank}>{rank}位</span>
      <RankingPortrait avatar={avatar} name={displayName} portrait={portrait} />
      <RankingName name={displayName} />
      <div className={styles.meter}>
        <AffectionHearts
          className={styles.hearts}
          ref={reveal?.(cue, fillHearts(score, maxScore))}
          {...{ participantName, requesterName, score, maxScore }}
        />
        {resetCount > 0 && (
          <span className={styles.crown}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m3 7 5 4 4-7 4 7 5-4-2 11H5Z M6 21h12" />
            </svg>
            <span aria-hidden="true">
              ×<RankingNumber cue={cue} value={resetCount} />
            </span>
            <span className={common.visuallyHidden}>メモリアルロビーのリセット {resetCount}回</span>
          </span>
        )}
      </div>
      <span className={styles.points}>
        <strong>
          <RankingNumber cue={cue} value={score} format="points" />
        </strong>
        <small>点</small>
      </span>
    </li>
  );
}

function ParticipantList({
  ranking,
  expanded,
  maxScore,
}: {
  readonly ranking: ParticipantAffectionRanking;
  readonly expanded: boolean;
  readonly maxScore: number;
}) {
  const { participant, displayName, entries } = ranking;
  const visible = expanded ? entries : entries.filter((entry) => entry.rank <= 3);
  const portrait = participantPortraits[participant];
  return (
    <section
      className={styles.list}
      aria-label={displayName}
      data-persona={portrait.fallbackVariant}
      style={{ gridRowEnd: `span ${1 + Math.max(1, visible.length)}` }}
    >
      <header>
        <h3>
          <RankingName name={displayName} />
        </h3>
        <RankingPortrait avatar={{ ...portrait, alt: "" }} name={displayName} portrait />
      </header>
      {visible.length === 0 ? (
        <p className={paper.status}>まだ集計対象がありません。</p>
      ) : (
        <ol>
          {visible.map((entry, index) => (
            <AffectionRow
              key={index}
              entry={entry}
              maxScore={maxScore}
              participantName={displayName}
              requesterName={entry.displayName}
            />
          ))}
        </ol>
      )}
    </section>
  );
}

function PageArrow({ back = false }: { readonly back?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.7"
    >
      <path d={back ? "M17 10H3m6-6-6 6 6 6" : "M3 10h14m-6-6 6 6-6 6"} />
    </svg>
  );
}

function RequesterList({
  query,
  page,
  currentIndex,
  previousPage,
  nextPage,
  canAdvance,
  pageFailed,
  restart,
}: ReturnType<typeof useRequesterRankings>) {
  const error = query.error instanceof RecordsApiError ? query.error : undefined;
  const preparing = error?.status === 503 && error.code === "INSIGHTS_UNAVAILABLE";
  const cursorExpired = pageFailed && error?.code === "CURSOR_INVALID";
  const paging = useRef<HTMLElement>(null);
  const start = currentIndex * REQUESTER_AFFECTION_PAGE_LIMIT;
  const firstName = useRef<HTMLHeadingElement>(null);
  const lastIndex = useRef(currentIndex);

  // Keep the radio focused when changing view, and start a new page at
  // its first requester instead of leaving focus on a disabled paging button.
  useLayoutEffect(() => {
    if (lastIndex.current === currentIndex) return;
    lastIndex.current = currentIndex;
    // A slow response must not pull focus back from a later interaction.
    const focused = document.activeElement;
    if (focused !== document.body && !paging.current?.contains(focused)) return;
    firstName.current?.focus({ preventScroll: true });
    firstName.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
  }, [currentIndex]);

  return (
    <>
      {query.isPending && (
        <output className={paper.status}>依頼者別の親愛度を読み込んでいます。</output>
      )}
      {query.error && !query.isFetchNextPageError && (
        <div className={paper.status}>
          {!page && preparing ? (
            <output>
              依頼者別の親愛度ランキングを準備しています。しばらくしてから再試行してください。
            </output>
          ) : (
            <span role="alert">
              {!page
                ? "依頼者別の親愛度ランキングを読み込めませんでした。"
                : "依頼者別の親愛度ランキングを更新できませんでした。"}
            </span>
          )}
          {!page && (
            <button className={paper.textButton} type="button" onClick={() => void restart()}>
              もう一度試す
            </button>
          )}
        </div>
      )}
      {page && (
        <>
          {page.requesters.length === 0 ? (
            <p className={paper.status}>まだ集計対象がありません。</p>
          ) : (
            <>
              <p className={styles.rosterCaption}>
                依頼者は名前順、3人の参加者は親愛度の高い順です。
              </p>
              {page.requesters.map((requester, index) => {
                const people = requester.participants.toSorted((a, b) => b.score - a.score);
                return (
                  <section
                    key={index}
                    aria-label={requester.displayName}
                    className={styles.rosterRow}
                  >
                    <h3
                      tabIndex={index === 0 ? -1 : undefined}
                      ref={index === 0 ? firstName : undefined}
                    >
                      <RankingPortrait avatar={requester.avatar} name={requester.displayName} />
                      <RankingName name={requester.displayName} />
                    </h3>
                    <ol>
                      {people.map((person) => (
                        <AffectionRow
                          key={person.participant}
                          portrait
                          entry={{
                            ...person,
                            rank: people.findIndex((item) => item.score === person.score) + 1,
                            avatar: { ...participantPortraits[person.participant], alt: "" },
                          }}
                          participantName={person.displayName}
                          requesterName={requester.displayName}
                          maxScore={page.maxScore}
                        />
                      ))}
                    </ol>
                  </section>
                );
              })}
            </>
          )}
          <nav className={styles.pages} ref={paging} aria-label="依頼者別のページ送り">
            {pageFailed && (
              <p role="alert">
                {cursorExpired
                  ? "ページの有効期限が切れました。最新の集計を最初から読み直してください。"
                  : "次の依頼者を読み込めませんでした。表示中の依頼者はそのまま確認できます。"}
              </p>
            )}
            <button
              type="button"
              className={paper.textButton}
              disabled={currentIndex === 0}
              aria-disabled={query.isFetching || undefined}
              onClick={previousPage}
            >
              <PageArrow back />
              前の10人
            </button>
            <output>
              {page.requesters.length === 0
                ? "0人"
                : `${start + 1}〜${start + page.requesters.length}人目`}
            </output>
            <button
              type="button"
              className={paper.textButton}
              disabled={!canAdvance && !pageFailed}
              aria-disabled={query.isFetching || undefined}
              onClick={() => void (cursorExpired ? restart() : nextPage())}
            >
              {query.isFetchingNextPage
                ? "読み込んでいます"
                : cursorExpired
                  ? "最初から読み直す"
                  : pageFailed
                    ? "もう一度試す"
                    : "次の10人"}
              {!pageFailed && <PageArrow />}
            </button>
          </nav>
        </>
      )}
    </>
  );
}

export function AffectionRankings({ order }: { readonly order?: readonly ParticipantSlot[] }) {
  const [expanded, setExpanded] = useState(false);
  const [view, setView] = useState<(typeof views)[number][0]>("participants");
  const isRoster = view === "requesters";
  const roster = useRequesterRankings(isRoster);
  const query = useInfiniteQuery({
    queryKey: ["affection-rankings"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => getAffectionRankings(pageParam, signal),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    select: (data) => mergeAffectionRankingPages(data.pages, data.pageParams),
  });
  useAuthenticationRecovery(query.error);
  const { data } = query;
  const initialError = data === undefined ? query.error : null;
  const paginationError = query.isFetchNextPageError ? query.error : null;
  const refreshError = data !== undefined && !query.isFetchNextPageError ? query.error : null;
  const hasLowerEntries = data?.rankings.some((ranking) =>
    ranking.entries.some((entry) => entry.rank > 3),
  );
  const apiError = initialError instanceof RecordsApiError ? initialError : undefined;
  const preparing = apiError?.status === 503 && apiError.code === "INSIGHTS_UNAVAILABLE";
  const generatedAt = isRoster ? roster.page?.generatedAt : data?.generatedAt;

  // Leave the cached snapshot in API order. Only the three display columns
  // follow the identified participants in the victory standings.
  const rankings = order
    ? data?.rankings.toSorted((a, b) => order.indexOf(a.participant) - order.indexOf(b.participant))
    : data?.rankings;

  return (
    <section
      className={`${styles.affection} ${motion.routeMotionItem}`}
      style={routeMotionDelay(80)}
      id="affection"
      tabIndex={-1}
      aria-labelledby="affection-rankings-title"
      aria-busy={isRoster ? roster.query.isFetching : query.isPending || query.isFetchingNextPage}
    >
      <RankingHeader
        id="affection-rankings-title"
        title={
          <>
            親愛度
            <wbr />
            ランキング
          </>
        }
        description={generatedAt && <RankingTime value={generatedAt} />}
      >
        <div className={paper.actions}>
          <RankingOptions
            name="affection-view"
            label="親愛度ランキングの表示方法"
            options={views}
            value={view}
            onChange={setView}
          />
          <div className={styles.more}>
            {isRoster
              ? roster.page && (
                  <button
                    className={paper.textButton}
                    type="button"
                    aria-disabled={roster.query.isFetching || undefined}
                    onClick={() => void roster.restart()}
                  >
                    {roster.query.isRefetching ? "更新しています" : "最新の集計に更新"}
                  </button>
                )
              : data &&
                (expanded || hasLowerEntries || query.hasNextPage) && (
                  <button
                    className={paper.textButton}
                    type="button"
                    aria-expanded={expanded}
                    aria-controls="affection-rankings-content"
                    onClick={() => setExpanded((current) => !current)}
                  >
                    {expanded ? "3位までに戻す" : "4位以下を表示"}
                    <DisclosureMark />
                  </button>
                )}
          </div>
        </div>
      </RankingHeader>
      {isRoster ? (
        <RequesterList {...roster} />
      ) : (
        <>
          {query.isPending && (
            <p className={paper.status} aria-live="polite">
              親愛度を読み込んでいます。
            </p>
          )}
          {preparing && (
            <output className={paper.status}>
              <strong>親愛度ランキングを準備しています</strong>
              <span>最初の集計が終わるまで、しばらくお待ちください。</span>
            </output>
          )}
          {initialError && !preparing && (
            <RankingError
              title="親愛度ランキングを読み込めませんでした"
              message={apiError?.message ?? "通信状態を確認してください。"}
              retry={() => void query.refetch()}
            />
          )}
          {refreshError && (
            <RankingError
              title={
                refreshError instanceof RecordsApiError
                  ? refreshError.message
                  : "親愛度ランキングを更新できませんでした。"
              }
              retry={() => void query.refetch()}
            />
          )}
          {data && (
            <>
              <div id="affection-rankings-content" className={styles.lists} data-aligned={!!order}>
                {rankings?.map((ranking) => (
                  <ParticipantList
                    key={ranking.participant}
                    ranking={ranking}
                    maxScore={data.maxScore}
                    expanded={expanded}
                  />
                ))}
              </div>
              {expanded && (query.hasNextPage || paginationError) && (
                <div
                  className={paper.status}
                  aria-live="polite"
                  aria-busy={query.isFetchingNextPage}
                >
                  {!hasLowerEntries && !paginationError && (
                    <p>続きを読み込むと、まだ表示されていない順位を確認できます。</p>
                  )}
                  {paginationError && (
                    <span role="alert">
                      {paginationError instanceof RecordsApiError
                        ? paginationError.message
                        : "続きを読み込めませんでした。"}
                    </span>
                  )}
                  <button
                    className={paper.textButton}
                    type="button"
                    disabled={query.isFetchingNextPage}
                    aria-label="親愛度ランキングの続きを読み込む"
                    onClick={() => void query.fetchNextPage()}
                  >
                    {query.isFetchingNextPage
                      ? "続きを読み込んでいます"
                      : paginationError
                        ? "続きをもう一度読み込む"
                        : "続きを読み込む"}
                  </button>
                </div>
              )}
              {expanded && (
                <div className={styles.return}>
                  <a href="#affection">親愛度ランキングの先頭へ</a>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
