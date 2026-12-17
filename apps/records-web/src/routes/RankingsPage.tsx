import { Theme } from "@radix-ui/themes";
import { useState } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type UseInfiniteQueryResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { getAffectionRankings, mergeAffectionRankingPages } from "../api/affectionRankings";
import { getCosts, jpyMicros } from "../api/costs";
import { RecordsApiError } from "../api/http";
import { getRankings } from "../api/rankings";
import {
  getRequesterAffectionRankings,
  REQUESTER_AFFECTION_PAGE_LIMIT,
} from "../api/requesterAffectionRankings";
import type {
  AffectionRankingsResponse,
  CostPeriod,
  CostsResponse,
  OpenAICostLine,
  ParticipantAffectionRanking,
  RequesterAffectionRanking,
} from "../api/types";
import { Avatar } from "../components/Avatar";
import { EditorialRankings, RankingPortrait } from "../components/EditorialRankings";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { formatCompletedDateTime } from "../lib/dateTime";
import { routeMotionDelay } from "../lib/routePresentation";
import { participantPortraits } from "../lib/victoryPortrait";
import commonStyles from "../styles/common.module.css";
import paperStyles from "../styles/editorialPaper.module.css";
import editorialStyles from "../styles/editorialRankings.module.css";
import rankingStyles from "../styles/rankings.module.css";
import routeStyles from "../styles/routeMotion.module.css";

const JAPANESE_HEADING_CLASS = `${commonStyles.japaneseText} ${commonStyles.japaneseHeading}`;
const JAPANESE_PROSE_CLASS = `${commonStyles.japaneseText} ${commonStyles.japaneseProse}`;
const COST_PERIODS: readonly { value: CostPeriod; label: string }[] = [
  { value: "week", label: "直近7日" },
  { value: "month", label: "今月" },
  { value: "all", label: "全期間" },
];
const COST_CATEGORIES: readonly {
  key: keyof CostsResponse["breakdown"];
  label: string;
  className: string;
}[] = [
  { key: "fargate", label: "Fargate", className: rankingStyles.costFargate },
  { key: "lambda", label: "Lambda", className: rankingStyles.costLambda },
  { key: "openai", label: "OpenAI", className: rankingStyles.costOpenai },
  { key: "dynamodb", label: "DynamoDB", className: rankingStyles.costDynamoDb },
  { key: "s3", label: "S3", className: rankingStyles.costS3 },
  { key: "otherAws", label: "その他AWS", className: rankingStyles.costOtherAws },
];

const AFFECTION_HEART_COUNT = 10;

function AffectionRankings({
  query,
}: {
  readonly query: UseInfiniteQueryResult<AffectionRankingsResponse>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [view, setView] = useState<"participants" | "requesters">("participants");
  const initialError = query.data === undefined ? query.error : null;
  const paginationError = query.isFetchNextPageError ? query.error : null;
  const refreshError = query.data !== undefined && !query.isFetchNextPageError ? query.error : null;
  const hasLowerEntries =
    query.data?.rankings.some((ranking) => ranking.entries.some((entry) => entry.rank > 3)) ??
    false;
  const apiError = initialError instanceof RecordsApiError ? initialError : undefined;
  const preparing = apiError?.status === 503 && apiError.code === "INSIGHTS_UNAVAILABLE";

  return (
    <section
      className={`${rankingStyles.affectionPanel} ${routeStyles.routeMotionItem}`}
      style={routeMotionDelay(120)}
      aria-labelledby="affection-rankings-title"
      aria-busy={view === "participants" && (query.isPending || query.isFetchingNextPage)}
    >
      <header className={rankingStyles.sectionHead}>
        <div>
          <h2 id="affection-rankings-title" className={JAPANESE_HEADING_CLASS}>
            親愛度ランキング
          </h2>
          {view === "participants" && query.data && (
            <p className={rankingStyles.updatedAt}>
              最終集計{" "}
              <time dateTime={query.data.generatedAt}>
                {formatCompletedDateTime(query.data.generatedAt)}
              </time>
            </p>
          )}
        </div>
        <div
          role="radiogroup"
          aria-label="親愛度ランキングの表示方法"
          className={rankingStyles.costPeriod}
        >
          {(
            [
              ["participants", "人格別"],
              ["requesters", "依頼者別"],
            ] as const
          ).map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="affection-view"
                value={value}
                checked={view === value}
                onChange={() => setView(value)}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </header>
      <div hidden={view !== "participants"}>
        {query.isPending && (
          <p className={rankingStyles.affectionStatus} aria-live="polite">
            親愛度を読み込んでいます。
          </p>
        )}
        {preparing && (
          <output className={rankingStyles.affectionStatus}>
            <strong>親愛度ランキングを準備しています</strong>
            <span>最初の集計が終わるまで、しばらくお待ちください。</span>
          </output>
        )}
        {initialError && !preparing && (
          <div className={rankingStyles.affectionStatus} role="alert">
            <strong>親愛度ランキングを読み込めませんでした</strong>
            <span>{apiError?.message ?? "通信状態を確認してください。"}</span>
            <button
              className={commonStyles.secondaryButton}
              type="button"
              onClick={() => void query.refetch()}
            >
              もう一度試す
            </button>
          </div>
        )}
        {query.data && (
          <>
            {refreshError && (
              <div className={rankingStyles.affectionRefreshError} role="alert">
                <span>
                  {refreshError instanceof RecordsApiError
                    ? refreshError.message
                    : "親愛度ランキングを更新できませんでした。"}
                </span>
                <button
                  className={commonStyles.secondaryButton}
                  type="button"
                  onClick={() => void query.refetch()}
                >
                  もう一度試す
                </button>
              </div>
            )}
            <div id="affection-rankings-content" className={rankingStyles.affectionRankingsGrid}>
              {query.data.rankings.map((ranking) => (
                <AffectionRankingCard
                  key={ranking.participant}
                  ranking={ranking}
                  maxScore={query.data.maxScore}
                  expanded={expanded}
                />
              ))}
            </div>
            {(expanded || hasLowerEntries || query.hasNextPage) && (
              <div className={rankingStyles.affectionDisclosure}>
                <button
                  className={commonStyles.secondaryButton}
                  type="button"
                  aria-expanded={expanded}
                  aria-controls="affection-rankings-content"
                  onClick={() => setExpanded((current) => !current)}
                >
                  {expanded ? "3位までに戻す" : "4位以下を表示"}
                </button>
              </div>
            )}
            {expanded && (query.hasNextPage || paginationError) && (
              <div
                className={rankingStyles.affectionLoadMore}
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
                  className={commonStyles.secondaryButton}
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
          </>
        )}
      </div>
      <div hidden={view !== "requesters"}>
        <RequesterAffectionRankings active={view === "requesters"} />
      </div>
    </section>
  );
}

function RequesterAffectionRankings({ active }: { readonly active: boolean }) {
  const [pageIndex, setPageIndex] = useState(0);
  const client = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: ["affection-rankings", "requesters"],
    enabled: active,
    // Keep the immutable snapshot while paging; refreshing every cached page
    // on focus would make request volume grow with the browsing history.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => getRequesterAffectionRankings(pageParam, signal),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  useAuthenticationRecovery(query.error);
  const pages = query.data?.pages;
  const currentIndex = Math.min(pageIndex, Math.max(0, (pages?.length ?? 1) - 1));
  const page = pages?.[currentIndex];
  const hasCachedNext = pages !== undefined && currentIndex + 1 < pages.length;
  const initialError = page === undefined ? query.error : null;
  const apiError = initialError instanceof RecordsApiError ? initialError : undefined;
  const preparing = apiError?.status === 503 && apiError.code === "INSIGHTS_UNAVAILABLE";
  const cursorExpired =
    query.error instanceof RecordsApiError && query.error.code === "CURSOR_INVALID";

  function restart() {
    setPageIndex(0);
    return client.resetQueries({ queryKey: ["affection-rankings", "requesters"], exact: true });
  }

  async function nextPage() {
    if (hasCachedNext) {
      setPageIndex(currentIndex + 1);
      return;
    }
    const result = await query.fetchNextPage();
    if (result.isSuccess && result.data.pages.length > currentIndex + 1) {
      setPageIndex(currentIndex + 1);
    }
  }

  return (
    <div aria-busy={query.isFetching}>
      <p className={rankingStyles.requesterAffectionDescription}>
        依頼者の名前順に10人ずつ表示します。各依頼者への親愛度が高い人格から並びます。
      </p>
      {query.isPending && <output>依頼者別の親愛度を読み込んでいます。</output>}
      {preparing && (
        <output>
          依頼者別の親愛度ランキングを準備しています。しばらくしてから再試行してください。
        </output>
      )}
      {initialError && !preparing && (
        <p role="alert">依頼者別の親愛度ランキングを読み込めませんでした。</p>
      )}
      {query.error && (
        <div className={rankingStyles.affectionRefreshError}>
          {page && (
            <span role="alert">
              {cursorExpired
                ? "ページの有効期限が切れました。最新の集計を最初から読み直してください。"
                : query.isFetchNextPageError
                  ? "次の依頼者を読み込めませんでした。表示中の依頼者はそのまま確認できます。"
                  : "依頼者別の親愛度ランキングを更新できませんでした。"}
            </span>
          )}
          <button
            className={commonStyles.secondaryButton}
            type="button"
            disabled={query.isFetching}
            onClick={() =>
              void (query.isFetchNextPageError && !cursorExpired ? nextPage() : restart())
            }
          >
            {cursorExpired ? "最初から読み直す" : "もう一度試す"}
          </button>
        </div>
      )}
      {page && (
        <>
          <div className={rankingStyles.requesterRefresh}>
            <p className={rankingStyles.updatedAt}>
              最終集計{" "}
              <time dateTime={page.generatedAt}>{formatCompletedDateTime(page.generatedAt)}</time>
            </p>
            <button type="button" disabled={query.isFetching} onClick={() => void restart()}>
              最新の集計に更新
            </button>
          </div>
          {page.requesters.length === 0 ? (
            <p className={rankingStyles.affectionEmpty}>まだ集計対象がありません。</p>
          ) : (
            <div
              className={`${rankingStyles.affectionRankingsGrid} ${rankingStyles.requesterAffectionGrid}`}
            >
              {page.requesters.map((requester, index) => (
                <RequesterAffectionCard
                  key={`${currentIndex}-${index}`}
                  requester={requester}
                  maxScore={page.maxScore}
                />
              ))}
            </div>
          )}
          <nav
            aria-label="依頼者別のページ送り"
            className={rankingStyles.requesterAffectionPagination}
          >
            <button
              className={commonStyles.secondaryButton}
              type="button"
              disabled={currentIndex === 0 || query.isFetching}
              onClick={() => setPageIndex(currentIndex - 1)}
            >
              前の10人
            </button>
            <output>
              {page.requesters.length === 0
                ? "0人"
                : `${currentIndex * REQUESTER_AFFECTION_PAGE_LIMIT + 1}〜${currentIndex * REQUESTER_AFFECTION_PAGE_LIMIT + page.requesters.length}人目`}
            </output>
            <button
              className={commonStyles.secondaryButton}
              type="button"
              disabled={(!hasCachedNext && !query.hasNextPage) || query.isFetching}
              onClick={() => void nextPage()}
            >
              {query.isFetchingNextPage ? "読み込んでいます" : "次の10人"}
            </button>
          </nav>
        </>
      )}
    </div>
  );
}

function RequesterAffectionCard({
  requester,
  maxScore,
}: {
  readonly requester: RequesterAffectionRanking;
  readonly maxScore: number;
}) {
  const participants = requester.participants.toSorted((left, right) => right.score - left.score);
  return (
    <section className={rankingStyles.affectionRankingCard} aria-label={requester.displayName}>
      <header>
        <RankingPortrait
          avatar={requester.avatar}
          name={requester.displayName}
          className={rankingStyles.requesterAvatar}
        />
        <h3>{requester.displayName}</h3>
      </header>
      <ol className={rankingStyles.affectionRankingList}>
        {participants.map((participant) => {
          const rank = participants.findIndex((entry) => entry.score === participant.score) + 1;
          return (
            <li
              key={participant.participant}
              value={rank}
              data-persona={participantPortraits[participant.participant].fallbackVariant}
            >
              <span className={rankingStyles.affectionRank}>{rank}位</span>
              <Avatar
                avatar={{
                  ...participantPortraits[participant.participant],
                  alt: `${participant.displayName}のアイコン`,
                }}
              />
              <span className={rankingStyles.affectionName}>{participant.displayName}</span>
              <AffectionScore
                participantName={participant.displayName}
                requesterName={requester.displayName}
                score={participant.score}
                maxScore={maxScore}
                resetCount={participant.resetCount}
              />
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function AffectionScore({
  score,
  resetCount = 0,
  participantName,
  requesterName,
  maxScore,
}: {
  readonly score: number;
  readonly resetCount?: number;
  readonly participantName: string;
  readonly requesterName: string;
  readonly maxScore: number;
}) {
  return (
    <>
      <div className={rankingStyles.affectionMeta}>
        <AffectionHearts
          participantName={participantName}
          requesterName={requesterName}
          score={score}
          maxScore={maxScore}
        />
        {resetCount > 0 && (
          <span className={rankingStyles.memorialCrown}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m3 7 5 4 4-7 4 7 5-4-2 11H5Z" />
              <path d="M6 21h12" />
            </svg>
            <span aria-hidden="true">×{resetCount}</span>
            <span className={commonStyles.visuallyHidden}>
              メモリアルロビーのリセット {resetCount}回
            </span>
          </span>
        )}
      </div>
      <span className={rankingStyles.affectionScore}>
        <strong>{score}</strong>
        <small> 点</small>
      </span>
    </>
  );
}

function AffectionRankingCard({
  ranking,
  maxScore,
  expanded,
}: {
  readonly ranking: ParticipantAffectionRanking;
  readonly maxScore: number;
  readonly expanded: boolean;
}) {
  const titleId = `affection-${ranking.participant}-title`;
  const visibleEntries = expanded
    ? ranking.entries
    : ranking.entries.filter((entry) => entry.rank <= 3);
  return (
    <section
      className={rankingStyles.affectionRankingCard}
      data-persona={participantPortraits[ranking.participant].fallbackVariant}
      aria-labelledby={titleId}
      style={{ gridRowEnd: `span ${1 + Math.max(1, visibleEntries.length)}` }}
    >
      <header className={`${rankingStyles.personaHeader} ${editorialStyles.halftone}`}>
        <h3 id={titleId}>{ranking.displayName}</h3>
        <Avatar
          avatar={{
            ...participantPortraits[ranking.participant],
            alt: `${ranking.displayName}のアイコン`,
          }}
        />
      </header>
      {visibleEntries.length === 0 ? (
        <p className={rankingStyles.affectionEmpty}>まだ集計対象がありません。</p>
      ) : (
        <ol className={rankingStyles.affectionRankingList}>
          {visibleEntries.map((entry, index) => (
            <li key={`${entry.rank}-${entry.displayName}-${index}`} value={entry.rank}>
              <span className={rankingStyles.affectionRank}>{entry.rank}位</span>
              <RankingPortrait
                avatar={entry.avatar}
                name={entry.displayName}
                className={rankingStyles.requesterAvatar}
              />
              <span className={rankingStyles.affectionName}>{entry.displayName}</span>
              <AffectionScore
                participantName={ranking.displayName}
                requesterName={entry.displayName}
                score={entry.score}
                maxScore={maxScore}
                resetCount={entry.resetCount}
              />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function AffectionHearts({
  participantName,
  requesterName,
  score,
  maxScore,
}: {
  readonly participantName: string;
  readonly requesterName: string;
  readonly score: number;
  readonly maxScore: number;
}) {
  const filledHearts =
    maxScore <= 0
      ? 0
      : Math.min(
          AFFECTION_HEART_COUNT,
          Math.max(0, Math.floor((score * AFFECTION_HEART_COUNT) / maxScore)),
        );
  return (
    <figure
      className={rankingStyles.affectionHearts}
      aria-label={`${participantName}から${requesterName}への親愛度 ${score}点（${maxScore}点満点、ハート${AFFECTION_HEART_COUNT}個中${filledHearts}個）`}
    >
      {Array.from({ length: AFFECTION_HEART_COUNT }, (_, index) => {
        const filled = index < filledHearts;
        return (
          <svg
            key={index}
            className={`${rankingStyles.affectionHeart} ${
              filled ? rankingStyles.affectionHeartFilled : ""
            }`}
            data-filled={filled}
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d="M12 21 4.13 13.56A5.18 5.18 0 0 1 11.45 6.23L12 6.8l.55-.57a5.18 5.18 0 0 1 7.32 7.33Z" />
          </svg>
        );
      })}
    </figure>
  );
}

function CostDashboard({
  costs,
  period,
  onPeriodChange,
}: {
  readonly costs: UseQueryResult<CostsResponse>;
  readonly period: CostPeriod;
  readonly onPeriodChange: (period: CostPeriod) => void;
}) {
  const apiError = costs.error instanceof RecordsApiError ? costs.error : undefined;
  const values = costs.data?.breakdown;
  const openaiCredit = costs.data?.openaiSubscriptionCredit;
  const openaiLines = costs.data?.openaiBreakdown;
  const nextOpenaiCredit = costs.data?.openaiNextSubscriptionCredit;
  const total = Number(costs.data?.total);
  const breakdown = COST_CATEGORIES.flatMap((category) => {
    const amount = values?.[category.key];
    if (amount === undefined) return [];
    const share = total > 0 ? (Number(amount) / total) * 100 : 0;
    return [{ ...category, amount: formatJpy(amount), share }];
  });

  return (
    <section
      className={[rankingStyles.costPanel, routeStyles.routeMotionItem].join(" ")}
      data-route-motion-terminal=""
      style={routeMotionDelay(120)}
      aria-labelledby="cost-dashboard-title"
      aria-busy={costs.isPending}
    >
      <header className={rankingStyles.sectionHead}>
        <div>
          <h2 id="cost-dashboard-title">概算費用</h2>
          {costs.data?.updatedAt && (
            <p className={rankingStyles.updatedAt}>
              最終更新{" "}
              <time dateTime={costs.data.updatedAt}>
                {formatCompletedDateTime(costs.data.updatedAt)}
              </time>
            </p>
          )}
        </div>
        <fieldset className={rankingStyles.costPeriod}>
          <legend className={commonStyles.visuallyHidden}>費用の集計期間</legend>
          {COST_PERIODS.map((option) => (
            <label key={option.value}>
              <input
                type="radio"
                name="cost-period"
                value={option.value}
                checked={period === option.value}
                onChange={() => onPeriodChange(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </fieldset>
      </header>

      {costs.isPending && (
        <p className={rankingStyles.costStatus} aria-live="polite">
          費用を読み込んでいます。
        </p>
      )}
      {costs.error && (
        <div className={rankingStyles.costStatus} role="alert">
          <strong>費用を取得できません</strong>
          <span>{apiError?.message ?? "通信状態を確認してください。"}</span>
          <button
            className={commonStyles.secondaryButton}
            type="button"
            onClick={() => void costs.refetch()}
          >
            もう一度試す
          </button>
        </div>
      )}
      {costs.data?.status === "unavailable" && (
        <output className={rankingStyles.costStatus}>
          <strong>費用を取得できません</strong>
          <span>有効な日次換算値がまだありません。</span>
        </output>
      )}
      {costs.data && costs.data.status !== "unavailable" && values && (
        <div className={rankingStyles.costContent}>
          <div className={rankingStyles.costSummary}>
            <div className={rankingStyles.totalLabel}>
              概算合計
              {costs.data.status === "partial" && <em>一部集計中</em>}
              <strong>{formatJpy(costs.data.total)}</strong>
            </div>
            <small>
              {formatCalendarDate(costs.data.startDate)}〜{formatCalendarDate(costs.data.endDate)}
              （日本時間）
            </small>
            <div className={rankingStyles.costStack} aria-hidden="true">
              {breakdown.map(
                ({ key, label, className, amount, share }) =>
                  share > 0 && (
                    <span
                      className={[rankingStyles.costStackPart, className].join(" ")}
                      style={{ inlineSize: String(share) + "%" }}
                      title={label + ": " + amount}
                      key={key}
                    />
                  ),
              )}
            </div>
          </div>
          <ul className={rankingStyles.costList}>
            {breakdown.map(({ key, label, className, amount, share }) => (
              <li key={key}>
                <span
                  className={[rankingStyles.costSwatch, className].join(" ")}
                  aria-hidden="true"
                />
                <span>{label}</span>
                <span className={rankingStyles.costShare}>
                  {share > 0 && share < 1 ? "1%未満" : `${Math.round(share)}%`}
                </span>
                <span className={rankingStyles.costAmount}>{amount}</span>
                {key === "openai" && openaiCredit && /[1-9]/u.test(openaiCredit) && (
                  <small>（ChatGPT特典で約{formatJpy(openaiCredit)}を充当）</small>
                )}
                {key === "openai" && openaiLines && openaiLines.length > 0 && (
                  <OpenAICostDetails key={period} lines={openaiLines} />
                )}
              </li>
            ))}
          </ul>
          <footer className={[JAPANESE_PROSE_CLASS, rankingStyles.costNotes].join(" ")}>
            {nextOpenaiCredit && (
              <p>
                次回のChatGPT特典付与予定は{formatCalendarDate(nextOpenaiCredit.date)}（$
                {nextOpenaiCredit.amountUsd}）です。
              </p>
            )}
            <p>
              米ドル建ての費用はFrankfurter v2の日次レートで円換算しています。共有固定費のRoute
              53は含みません。
            </p>
          </footer>
        </div>
      )}
    </section>
  );
}

const TOKEN_LABELS = {
  input: "入力",
  output: "出力",
  input_cached: "キャッシュ読込",
  input_cache_write_30m: "キャッシュ書込（30分）",
  input_cache_write_12h: "キャッシュ書込（12時間）",
  total: "一括",
  other: "その他",
  legacy: "内訳取得前",
} satisfies Record<OpenAICostLine["tokenType"], string>;

function OpenAICostDetails({ lines }: { readonly lines: readonly OpenAICostLine[] }) {
  const groups = Map.groupBy(lines, (line) => line.model);
  const sum = (rows: readonly OpenAICostLine[]) =>
    rows.reduce((total, line) => total + jpyMicros(line.amount), 0n);
  return (
    <details className={rankingStyles.modelCosts}>
      <summary>モデル別の内訳</summary>
      <div>
        <span>ChatGPT特典適用前</span>
        <span>{formatJpy(sum(lines))}</span>
      </div>
      {Array.from(groups, ([model, rows]) => (
        <dl key={model}>
          <div>
            <dt>{model === "other" ? "その他" : model}</dt>
            <dd>{formatJpy(sum(rows))}</dd>
          </div>
          {rows.map((row) => (
            <div key={row.tokenType}>
              <dt>{TOKEN_LABELS[row.tokenType]}</dt>
              <dd>{formatJpy(row.amount)}</dd>
            </div>
          ))}
        </dl>
      ))}
    </details>
  );
}

function formatJpy(value: string | bigint): string {
  const micros = typeof value === "bigint" ? value : jpyMicros(value);
  const rounded = (micros + 999_999n) / 1_000_000n;
  return `¥${rounded.toLocaleString("ja-JP")}`;
}

function formatCalendarDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return value;
  return Number(match[1]) + "年" + Number(match[2]) + "月" + Number(match[3]) + "日";
}

export default function RankingsPage() {
  const [period, setPeriod] = useState<CostPeriod>("week");
  const rankings = useQuery({
    queryKey: ["rankings"],
    queryFn: ({ signal }) => getRankings(signal),
  });
  const affectionRankings = useInfiniteQuery({
    queryKey: ["affection-rankings"],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => getAffectionRankings(pageParam, signal),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    select: (data) => mergeAffectionRankingPages(data.pages, data.pageParams),
  });
  const costs = useQuery({
    queryKey: ["costs", period],
    queryFn: ({ signal }) => getCosts(period, signal),
  });
  useAuthenticationRecovery(rankings.error);
  useAuthenticationRecovery(affectionRankings.error);
  useAuthenticationRecovery(costs.error);

  return (
    <Theme
      className={`${paperStyles.paper} ${editorialStyles.editorial}`}
      hasBackground={false}
      grayColor="slate"
      accentColor="gray"
    >
      <EditorialRankings query={rankings} />
      <div className={rankingStyles.rankingsGrid}>
        <AffectionRankings query={affectionRankings} />
        <CostDashboard costs={costs} period={period} onPeriodChange={setPeriod} />
      </div>
    </Theme>
  );
}
