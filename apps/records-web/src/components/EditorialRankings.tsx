import "@radix-ui/themes/tokens/base.css";
import "@radix-ui/themes/tokens/colors/slate.css";
import "@radix-ui/themes/components.css";
import { Avatar as RadixAvatar } from "@radix-ui/themes";
import type { UseQueryResult } from "@tanstack/react-query";

import { RecordsApiError } from "../api/http";
import type { AvatarRef, RankingEntry, RankingsResponse } from "../api/types";
import { formatCompletedDateTime } from "../lib/dateTime";
import { routeMotionDelay } from "../lib/routePresentation";
import { victoryPortrait } from "../lib/victoryPortrait";
import commonStyles from "../styles/common.module.css";
import styles from "../styles/editorialRankings.module.css";
import routeStyles from "../styles/routeMotion.module.css";

const nameSegments = new Intl.Segmenter("ja", { granularity: "grapheme" });

function shareLabel(count: number, total: number): string {
  const rounded = total > 0 ? Math.round((count / total) * 100) : 0;
  return count > 0 && rounded === 0 ? "1%未満" : `${rounded}%`;
}

export function RankingPortrait({
  avatar,
  name,
  className,
}: {
  readonly avatar: AvatarRef;
  readonly name: string;
  readonly className: string;
}) {
  return (
    <span className={className} aria-hidden="true">
      <RadixAvatar
        src={avatar.kind === "image" ? (avatar.url ?? undefined) : undefined}
        alt=""
        referrerPolicy="no-referrer"
        fallback={nameSegments.segment(name.trim()).containing(0)?.segment ?? "?"}
        size="1"
        radius="full"
      />
    </span>
  );
}

type RankingVariant = "wins" | "requests";

function RankingTable({
  variant,
  entries,
  total,
}: {
  readonly variant: RankingVariant;
  readonly entries: readonly RankingEntry[];
  readonly total: number;
}) {
  const wins = variant === "wins";
  return (
    <table className={`${styles.table} ${wins ? styles.wins : styles.requests}`}>
      <caption className={commonStyles.visuallyHidden}>
        {wins ? "勝利回数ランキング" : "依頼回数ランキング"}
      </caption>
      <thead className={wins ? styles.hiddenHeader : undefined}>
        <tr>
          {["順位", wins ? "参加者" : "依頼者", wins ? "勝利回数" : "回数", "割合"].map((label) => (
            <th scope="col" key={label}>
              <span className={wins ? commonStyles.visuallyHidden : undefined}>{label}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {entries.map((entry, index) => (
          <tr
            key={`${entry.rank}-${entry.displayName}-${index}`}
            className={entry.rank === 1 && total > 0 ? styles.first : undefined}
            data-persona={wins ? entry.avatar.fallbackVariant : undefined}
          >
            <td>{entry.rank}位</td>
            <th scope="row">
              <span className={styles.name}>
                <RankingPortrait
                  avatar={wins ? victoryPortrait(entry.avatar) : entry.avatar}
                  name={entry.displayName}
                  className={wins ? styles.runnerPortrait : styles.requesterAvatar}
                />
                <span>{entry.displayName}</span>
              </span>
            </th>
            <td>
              <strong>{entry.count}</strong>
              <small>{wins ? " 勝" : " 回"}</small>
            </td>
            <td>
              <span className={styles.portion}>
                {!wins && total > 0 && (
                  <span className={styles.track} aria-hidden="true">
                    {entry.count > 0 && (
                      <span style={{ width: `${(entry.count / total) * 100}%` }} />
                    )}
                  </span>
                )}
                {shareLabel(entry.count, total)}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function VictoryStandings({
  entries,
  total,
}: {
  readonly entries: readonly RankingEntry[];
  readonly total: number;
}) {
  const leaders = entries.filter((entry) => entry.rank === 1);
  const [leader] = leaders;
  if (total === 0 || leaders.length !== 1 || !leader) {
    return (
      <>
        {total > 0 && leaders.length > 1 && <p className={styles.lead}>同率1位</p>}
        <RankingTable variant="wins" entries={entries} total={total} />
      </>
    );
  }
  const runners = entries.filter((entry) => entry.rank !== 1);
  const seconds = runners.filter((entry) => entry.rank === 2);
  const [second] = seconds;
  return (
    <>
      <div
        className={`${styles.spotlight} ${styles.halftone}`}
        data-persona={leader.avatar.fallbackVariant}
      >
        <div className={styles.leaderCopy}>
          <div className={styles.winner}>
            <span>1位</span>
            <h3>{leader.displayName}</h3>
          </div>
          <p className={styles.score}>
            <strong>{leader.count}</strong>勝
          </p>
          <p className={styles.share}>全勝利の{shareLabel(leader.count, total)}</p>
        </div>
        <RankingPortrait
          avatar={victoryPortrait(leader.avatar)}
          name={leader.displayName}
          className={styles.leaderPortrait}
        />
      </div>
      <div className={styles.winShares} aria-hidden="true">
        {entries.map(
          (entry, index) =>
            entry.count > 0 && (
              <span
                key={`${entry.rank}-${index}`}
                data-persona={entry.avatar.fallbackVariant}
                style={{ flexGrow: entry.count }}
              />
            ),
        )}
      </div>
      {second && second.count < leader.count && (
        <p className={styles.lead}>
          {seconds.length === 1 ? `2位の${second.displayName}に` : "2位と"}
          {leader.count - second.count}勝差
        </p>
      )}
      {runners.length > 0 && <RankingTable variant="wins" entries={runners} total={total} />}
    </>
  );
}

function RankingColumn({
  variant,
  query,
}: {
  readonly variant: RankingVariant;
  readonly query: UseQueryResult<RankingsResponse>;
}) {
  const wins = variant === "wins";
  const title = wins ? "勝利回数" : "依頼回数";
  const entries = query.data?.[variant] ?? [];
  const total = entries.reduce((sum, entry) => sum + entry.count, 0);
  const error = query.error instanceof RecordsApiError ? query.error : undefined;
  const preparing = error?.status === 503 && error.code === "INSIGHTS_UNAVAILABLE";

  return (
    <section
      className={`${styles.column} ${routeStyles.routeMotionItem}`}
      style={routeMotionDelay(wins ? 60 : 100)}
      aria-labelledby={`${variant}-ranking-title`}
      aria-busy={query.isPending}
    >
      <header className={styles.sectionHead}>
        <h2 id={`${variant}-ranking-title`}>{title}</h2>
        {query.isSuccess && entries.length > 0 && (
          <output aria-label={`${title}ランキングの${wins ? "合計" : "上位合計"}`}>
            {wins ? "全" : "上位合計"}
            {total}
            {wins ? "勝" : "回"}
          </output>
        )}
      </header>
      {query.isPending && (
        <p className={styles.status} aria-live="polite">
          集計結果を読み込んでいます。
        </p>
      )}
      {preparing && (
        <output className={styles.status}>
          <strong>集計を準備しています</strong>
          <span>最初の集計が終わるまで、しばらくお待ちください。</span>
        </output>
      )}
      {query.isError && !preparing && (
        <div className={styles.status} role="alert">
          <strong>ランキングを読み込めませんでした</strong>
          <span>{error?.message ?? "通信状態を確認してください。"}</span>
          <button
            type="button"
            className={commonStyles.secondaryButton}
            onClick={() => void query.refetch()}
          >
            もう一度試す
          </button>
        </div>
      )}
      {query.isSuccess &&
        (entries.length === 0 ? (
          <p className={styles.status}>
            <strong>まだ集計対象がありません</strong>
            <span>完了した議論が記録されると、ここに表示されます。</span>
          </p>
        ) : wins ? (
          <VictoryStandings entries={entries} total={total} />
        ) : (
          <RankingTable variant={variant} entries={entries} total={total} />
        ))}
    </section>
  );
}

export function EditorialRankings({ query }: { readonly query: UseQueryResult<RankingsResponse> }) {
  return (
    <>
      <header
        className={`${styles.masthead} ${routeStyles.routeMotionItem}`}
        data-route-motion-ready={query.isPending ? undefined : ""}
        style={routeMotionDelay(0)}
      >
        <div className={styles.folio}>
          <span>シッテムの箱 議事録</span>
          {query.data && (
            <span>
              最終集計
              <time dateTime={query.data.generatedAt}>
                {formatCompletedDateTime(query.data.generatedAt)}
              </time>
            </span>
          )}
        </div>
        <h1 tabIndex={-1}>いろいろな記録</h1>
      </header>
      <div className={styles.spread}>
        <RankingColumn variant="wins" query={query} />
        <RankingColumn variant="requests" query={query} />
      </div>
    </>
  );
}
