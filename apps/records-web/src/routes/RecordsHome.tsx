import { CSPProvider } from "@base-ui/react/csp-provider";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { RecordsApiError } from "../api/http";
import { getRecordRequesters } from "../api/recordList";
import type { ParticipantSlot, RequesterSummary } from "../api/types";
import { ArchiveSky } from "../components/ArchiveMarks";
import { AvatarSelect, type AvatarSelectOption } from "../components/AvatarSelect";
import { RecordLoading } from "../components/RecordLoading";
import { RecordRow } from "../components/RecordRow";
import { ErrorPanel } from "../components/ErrorPanel";
import { archiveLight, useArchiveReading } from "../hooks/useArchiveReading";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { useRecordsArchive } from "../hooks/useRecordsArchive";
import { archiveListQuery } from "../lib/archiveListQuery";
import { revisionDateParts } from "../lib/dateTime";
import { memorialParticipants, speakerName } from "../lib/memorialParticipants";
import { routeMotionDelay } from "../lib/routePresentation";
import book from "../styles/book.module.css";
import commonStyles from "../styles/common.module.css";
import styles from "../styles/home.module.css";
import routeStyles from "../styles/routeMotion.module.css";

const weekday = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", weekday: "short" });

export default function RecordsHome({
  csrfToken,
  startupArchive = false,
}: {
  readonly csrfToken: string;
  readonly startupArchive?: boolean;
}): React.JSX.Element {
  const client = useQueryClient();
  const { filters, requestedCount, showMore, updateFilters, rememberRecord } = useRecordsArchive();
  const { winner, sort, search, requester } = filters;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const requesterRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const observedPageCountRef = useRef<number | undefined>(undefined);
  const [appendMotionIds, setAppendMotionIds] = useState<ReadonlySet<string>>(() => new Set());
  const [composing, setComposing] = useState(false);
  const normalizedSearch = search.trim();
  const [debouncedSearch, setDebouncedSearch] = useState(normalizedSearch);
  useEffect(() => {
    if (composing) return;
    if (!normalizedSearch) {
      setDebouncedSearch("");
      return;
    }
    const timeout = window.setTimeout(() => setDebouncedSearch(normalizedSearch), 300);
    return () => window.clearTimeout(timeout);
  }, [composing, normalizedSearch]);
  const criteriaReady = !composing && normalizedSearch === debouncedSearch;
  const searchActive = debouncedSearch !== "" || requester !== "";
  const listQuery = useMemo(
    () => archiveListQuery({ winner, sort, search: debouncedSearch, requester }, csrfToken),
    [csrfToken, debouncedSearch, requester, sort, winner],
  );
  const { queryKey } = listQuery;
  const records = useInfiniteQuery({
    ...listQuery,
    enabled: criteriaReady,
    // A failed startup prefetch is shown immediately with the existing retry action.
    retryOnMount: !(startupArchive && !searchActive && !winner && sort === "newest"),
  });
  const [requesterFilterOpened, setRequesterFilterOpened] = useState(false);
  const requestersEnabled = requesterFilterOpened || requester !== "";
  const candidates = useInfiniteQuery({
    queryKey: ["records", "requesters"],
    enabled: requestersEnabled,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => getRecordRequesters(pageParam, signal),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const { fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = records;
  useAuthenticationRecovery(records.error);
  useAuthenticationRecovery(candidates.error);

  useEffect(() => {
    if (!criteriaReady) void client.cancelQueries({ queryKey, exact: true });
  }, [client, criteriaReady, queryKey]);

  useEffect(() => {
    if (
      requestersEnabled &&
      candidates.hasNextPage &&
      !candidates.isFetching &&
      !candidates.isError
    ) {
      void candidates.fetchNextPage();
    }
  }, [candidates, requestersEnabled]);

  useEffect(() => {
    if (
      records.error instanceof RecordsApiError &&
      records.error.code === "CURSOR_INVALID" &&
      records.data !== undefined &&
      criteriaReady
    ) {
      void client.resetQueries({ queryKey, exact: true });
    }
    if (
      candidates.error instanceof RecordsApiError &&
      candidates.error.code === "CURSOR_INVALID" &&
      candidates.data !== undefined
    ) {
      void client.resetQueries({ queryKey: ["records", "requesters"], exact: true });
    }
  }, [
    candidates.data,
    candidates.error,
    client,
    criteriaReady,
    queryKey,
    records.data,
    records.error,
  ]);

  const loadedRecords = useMemo(
    () => records.data?.pages.flatMap((page) => page.items) ?? [],
    [records.data],
  );

  useLayoutEffect(() => {
    observedPageCountRef.current = undefined;
    setAppendMotionIds(new Set());
  }, [sort, winner, debouncedSearch, requester]);

  useLayoutEffect(() => {
    const pages = records.data?.pages;
    if (!pages) return;
    const previousPageCount = observedPageCountRef.current;
    observedPageCountRef.current = pages.length;
    if (previousPageCount === undefined) return;
    if (pages.length < previousPageCount) {
      setAppendMotionIds(new Set());
      return;
    }
    if (pages.length === previousPageCount) return;
    const addedRecordIds = new Set(
      pages
        .slice(previousPageCount)
        .values()
        .flatMap((page) => page.items.values().map((record) => record.recordId)),
    );
    if (addedRecordIds.size === 0) return;
    setAppendMotionIds((current) => current.union(addedRecordIds));
  }, [records.data?.pages]);

  const consumeAppendMotion = useCallback((recordId: string) => {
    setAppendMotionIds((current) => {
      if (!current.has(recordId)) return current;
      const next = new Set(current);
      next.delete(recordId);
      return next;
    });
  }, []);

  const requesterOptions = useMemo<readonly AvatarSelectOption<string>[]>(() => {
    const requesters = new Map<string, RequesterSummary>();
    for (const page of candidates.data?.pages ?? []) {
      for (const item of page.items) {
        if (!requesters.has(item.displayName)) requesters.set(item.displayName, item);
      }
    }
    // A chosen name remains available while candidates refresh or return no records.
    if (requester && !requesters.has(requester)) {
      requesters.set(requester, {
        displayName: requester,
        avatar: {
          kind: "placeholder",
          url: null,
          alt: `${requester}のアバター`,
          fallbackVariant: "cyan",
        },
      });
    }
    return [
      { value: "", label: "すべて", avatar: null },
      ...Array.from(requesters.values())
        .sort((a, b) => a.displayName.localeCompare(b.displayName, "ja-JP"))
        .map((item) => ({ value: item.displayName, label: item.displayName, avatar: item.avatar })),
    ];
  }, [candidates.data, requester]);

  const winnerOptions = useMemo<readonly AvatarSelectOption<ParticipantSlot | "">[]>(() => {
    const participants = new Map(
      loadedRecords
        .values()
        .flatMap((record) =>
          record.participants
            .values()
            .map((participant) => [participant.slot, participant] as const),
        ),
    );
    return [
      { value: "", label: "すべて", avatar: null },
      ...Object.entries(memorialParticipants).map(([slot, fallback]) => {
        const participantSlot = slot as ParticipantSlot;
        const participant = participants.get(participantSlot);
        return {
          value: participantSlot,
          label: participant
            ? speakerName(participantSlot, participant.displayName)
            : fallback.name,
          avatar: participant?.avatar ?? {
            kind: "placeholder" as const,
            url: null,
            alt: `${fallback.name}のアバター`,
            fallbackVariant: fallback.color,
          },
        };
      }),
    ];
  }, [loadedRecords]);

  const visibleRecords = useMemo(
    () => (criteriaReady ? loadedRecords.slice(0, requestedCount) : []),
    [criteriaReady, loadedRecords, requestedCount],
  );
  const indexRef = useArchiveReading(visibleRecords);
  const days = useMemo(
    () =>
      Map.groupBy(
        visibleRecords.map((record, index) => ({
          record,
          index,
          when: revisionDateParts(record.completedAt),
        })),
        ({ when }) => when.month + when.day,
      ),
    [visibleRecords],
  );
  const filtered = !!(normalizedSearch || requester || winner);
  const needsMore =
    (searchActive || requestedCount > 12) && loadedRecords.length < requestedCount && hasNextPage;
  const searching = !criteriaReady || records.isPending || (needsMore && !records.isError);
  const canShowMore = criteriaReady && (hasNextPage || loadedRecords.length > requestedCount);

  useEffect(() => {
    if (criteriaReady && needsMore && !records.isFetching && !records.isError) {
      void fetchNextPage();
    }
  }, [criteriaReady, fetchNextPage, needsMore, records.isError, records.isFetching]);

  useLayoutEffect(() => {
    const visibleRecordIds = new Set(visibleRecords.values().map((record) => record.recordId));
    setAppendMotionIds((current) =>
      current.isSubsetOf(visibleRecordIds) ? current : current.intersection(visibleRecordIds),
    );
  }, [visibleRecords]);

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (
      !sentinel ||
      !canShowMore ||
      searching ||
      records.isFetching ||
      records.isError ||
      !("IntersectionObserver" in window)
    )
      return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.unobserve(sentinel);
        showMore();
      },
      { rootMargin: "320px 0px", threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [canShowMore, records.isError, records.isFetching, requestedCount, searching, showMore]);

  const error = records.error instanceof RecordsApiError ? records.error : undefined;

  return (
    <div className={styles.archivePage}>
      <header
        className={`${styles.heading} ${routeStyles.routeMotionItem}`}
        data-route-motion-ready={searching ? undefined : ""}
        style={routeMotionDelay(0)}
      >
        <h1
          ref={headingRef}
          className={`${commonStyles.japaneseText} ${commonStyles.japaneseHeading}`}
          tabIndex={-1}
        >
          議論の記録
        </h1>
        <output className={styles.total}>
          {!searching && !records.isError && (
            <>
              <b>{visibleRecords.length}</b>件を表示
            </>
          )}
        </output>
      </header>
      <CSPProvider disableStyleElements>
        <section
          className={`${styles.filters} ${routeStyles.routeMotionItem}`}
          data-route-motion-terminal={!searching && visibleRecords.length === 0 ? "" : undefined}
          style={routeMotionDelay(40)}
          aria-label="記録の絞り込み"
        >
          <label>
            全記録から検索
            <span className={styles.search}>
              <svg
                aria-hidden="true"
                width="21"
                height="21"
                viewBox="0 0 24 24"
                stroke="currentColor"
                fill="none"
                strokeWidth="1.8"
                strokeLinecap="round"
              >
                <circle cx="10" cy="10" r="6.5" />
                <path d="m15 15 6 6" />
              </svg>
              <input
                ref={searchRef}
                type="search"
                autoComplete="off"
                value={search}
                onChange={(event) => updateFilters({ search: event.target.value })}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={(event) => {
                  updateFilters({ search: event.currentTarget.value });
                  setComposing(false);
                }}
                maxLength={1000}
                placeholder="議題や勝者名を入力"
                aria-describedby="archive-search-scope"
              />
            </span>
          </label>
          <span id="archive-search-scope" hidden>
            全記録の質問文・勝者名を検索
          </span>
          <AvatarSelect
            positionerClassName={book.volume}
            ref={requesterRef}
            label="依頼者"
            value={requester}
            options={requesterOptions}
            status={
              candidates.isFetching
                ? "依頼者の候補を読み込んでいます。"
                : candidates.isError
                  ? "依頼者の候補を読み込めませんでした。メニューを閉じて再試行できます。"
                  : undefined
            }
            onOpen={() => setRequesterFilterOpened(true)}
            onChange={(value) => updateFilters({ requester: value })}
          />
          <AvatarSelect
            positionerClassName={book.volume}
            label="勝者"
            value={winner}
            options={winnerOptions}
            onChange={(value) => updateFilters({ winner: value })}
          />
          <fieldset className={styles.sortField}>
            <legend>並び順</legend>
            <div className={styles.sortSegment} data-sort={sort}>
              {(["newest", "oldest"] as const).map((value) => (
                <label className={styles.sortOption} key={value}>
                  <input
                    className={commonStyles.visuallyHidden}
                    type="radio"
                    name="records-sort"
                    value={value}
                    checked={sort === value}
                    onChange={() => updateFilters({ sort: value })}
                  />
                  {value === "newest" ? "新しい順" : "古い順"}
                </label>
              ))}
            </div>
          </fieldset>
          {filtered && (
            <button
              type="button"
              className={styles.clearFilters}
              onClick={() => {
                updateFilters({ search: "", requester: "", winner: "" });
                searchRef.current?.focus();
              }}
            >
              絞り込みを解除
            </button>
          )}
        </section>
      </CSPProvider>
      {candidates.isError && (
        <ErrorPanel
          titleAs="h2"
          title="依頼者の候補を読み込めませんでした"
          message="通信状態を確認してください。"
          onRetry={() => {
            requesterRef.current?.focus();
            void (candidates.isFetchNextPageError
              ? candidates.fetchNextPage()
              : candidates.refetch());
          }}
        />
      )}
      {searching &&
        visibleRecords.length === 0 &&
        (filtered ? (
          <output className={styles.loadingLine}>全記録から探しています。</output>
        ) : (
          <RecordLoading />
        ))}
      {criteriaReady && records.isError && (
        <ErrorPanel
          titleAs="h2"
          title="記録を読み込めませんでした"
          message={error?.message ?? "通信状態を確認してください。"}
          requestId={error?.requestId}
          onRetry={() => {
            headingRef.current?.focus();
            void (isFetchNextPageError ? fetchNextPage() : records.refetch());
          }}
        />
      )}
      {!searching && !records.isError && !hasNextPage && visibleRecords.length === 0 && (
        <section className={styles.empty}>
          <h2>{filtered ? "該当する記録はありません" : "まだ記録がありません"}</h2>
          {filtered && <p>条件を変更して、もう一度探してみてください。</p>}
        </section>
      )}
      <section
        ref={indexRef}
        className={styles.index}
        aria-label="完了した議論"
        data-archive-ready={!searching && !records.isFetching ? "" : undefined}
      >
        {days.size > 0 && (
          <div className={styles.columns} aria-hidden="true">
            <span>完了日</span>
            <span>時刻</span>
            <span>議題</span>
            <span>依頼者</span>
            <span>勝者</span>
          </div>
        )}
        {Array.from(days, ([date, group]) => {
          const first = group[0]!;
          const { period, shift } = archiveLight(first.when.time);
          return (
            <div key={date} className={styles.dayGroup} data-sky={period} data-shift={shift}>
              <h2 className={styles.day}>
                <span>{first.when.month}</span>
                <b>
                  {first.when.day}
                  <span>（{weekday.format(new Date(first.record.completedAt))}）</span>
                </b>
                <ArchiveSky />
              </h2>
              <div className={styles.entries}>
                {group.map(({ record, index, when }) => (
                  <RecordRow
                    key={record.recordId}
                    record={record}
                    date={date}
                    time={when.time}
                    motionDelay={60 + Math.min(index, 5) * 12}
                    motionTerminal={index === visibleRecords.length - 1}
                    appended={appendMotionIds.has(record.recordId)}
                    onAppendAnimationEnd={consumeAppendMotion}
                    onOpen={rememberRecord}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </section>
      {canShowMore && (
        <div
          className={styles.loadMore}
          ref={loadMoreRef}
          aria-busy={isFetchingNextPage}
          aria-live="polite"
        >
          {searching || isFetchingNextPage ? (
            <span>次の記録を読み込んでいます。</span>
          ) : isFetchNextPageError ? (
            <button
              className={commonStyles.secondaryButton}
              type="button"
              onClick={() => void fetchNextPage()}
            >
              次の記録をもう一度読み込む
            </button>
          ) : "IntersectionObserver" in window ? (
            <span>この位置までスクロールすると、次の記録を自動で読み込みます。</span>
          ) : (
            <button className={commonStyles.secondaryButton} type="button" onClick={showMore}>
              さらに読み込む
            </button>
          )}
        </div>
      )}
    </div>
  );
}
