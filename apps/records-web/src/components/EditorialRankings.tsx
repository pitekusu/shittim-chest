import type { UseQueryResult } from "@tanstack/react-query";

import { RecordsApiError } from "../api/http";
import type { RankingEntry, RankingsResponse } from "../api/types";
import { routeMotionDelay } from "../lib/routePresentation";
import common from "../styles/common.module.css";
import paper from "../styles/editorialPaper.module.css";
import styles from "../styles/editorialRankings.module.css";
import motion from "../styles/routeMotion.module.css";
import {
  RankingError,
  RankingHeader,
  RankingName,
  RankingPortrait,
  RankingTime,
} from "./RankingParts";

function shareLabel(count: number, total: number): string {
  const rounded = total > 0 ? Math.round((count / total) * 100) : 0;
  return count > 0 && rounded === 0 ? "1%未満" : `${rounded}%`;
}

type StandingsProps = {
  readonly entries: readonly RankingEntry[];
  readonly total: number;
};

function RequestTable({ entries, total }: StandingsProps) {
  return (
    <table className={styles.requestTable} data-large={total >= 10000}>
      <caption className={common.visuallyHidden}>
        依頼回数ランキング。割合は上位{entries.length}人の依頼合計に対する割合です。
      </caption>
      <thead>
        <tr>
          <th scope="col">順位</th>
          <th scope="col">依頼者</th>
          <th scope="col">回数</th>
          <th scope="col">割合</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry, index) => (
          <tr key={index} data-first={entry.rank === 1 && total > 0}>
            <td>
              <span className={paper.rank}>{entry.rank}位</span>
            </td>
            <th scope="row">
              <div className={styles.requestWho}>
                <RankingPortrait avatar={entry.avatar} name={entry.displayName} />
                <RankingName name={entry.displayName} />
              </div>
            </th>
            <td>
              <span className={styles.mobileKey} aria-hidden="true">
                回数
              </span>
              <span className={paper.quantity}>
                <strong>{entry.count.toLocaleString("ja-JP")}</strong>
                <small>回</small>
              </span>
            </td>
            <td>
              <span className={styles.mobileKey} aria-hidden="true">
                割合
              </span>
              <div className={styles.portion}>
                {total > 0 && (
                  <span className={styles.track} aria-hidden="true">
                    <span style={{ width: `${(entry.count / total) * 100}%` }} />
                  </span>
                )}
                <span>{shareLabel(entry.count, total)}</span>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function VictoryDifference({ entries, total }: StandingsProps) {
  if (total === 0) return null;
  const leaders = entries.filter((entry) => entry.rank === 1);
  if (leaders.length > 1) return <strong className={styles.difference}>同率1位</strong>;
  const [leader] = leaders;
  const seconds = entries.filter((entry) => entry.rank === 2);
  const [second] = seconds;
  if (!leader || !second || second.count >= leader.count) return null;
  return (
    <span className={styles.difference}>
      <RankingName name={leader.displayName} />と
      {seconds.length === 1 ? <RankingName name={second.displayName} /> : "2位"}は
      <b>{(leader.count - second.count).toLocaleString("ja-JP")}勝差</b>
    </span>
  );
}

// The open arc is divided into ten equal intervals. The exact counts and
// the rounded percentage are text, so neither colour nor the arc is required.
function VictoryPortrait({
  entry,
  total,
}: {
  readonly entry: RankingEntry;
  readonly total: number;
}) {
  const arc = "M34.123 155.28A86 86 0 1 1 165.877 155.28";
  return (
    <div className={styles.dial} aria-hidden="true">
      {total > 0 && (
        <svg viewBox="0 0 200 200" fill="none">
          <g>
            {Array.from({ length: 11 }, (_, index) => (
              <path
                key={index}
                transform={`rotate(${index * 26 - 130} 100 100)`}
                d={index % 5 === 0 ? "M100 1v9" : "M100 5v5"}
              />
            ))}
          </g>
          <path className={styles.axis} d={arc} strokeWidth="2" />
          {entry.count > 0 && (
            <path
              className={styles.arc}
              d={arc}
              strokeWidth="5"
              pathLength="100"
              strokeDasharray={`${(100 * entry.count) / total} 100`}
            />
          )}
        </svg>
      )}
      <RankingPortrait avatar={entry.avatar} name={entry.displayName} portrait />
    </div>
  );
}

function VictoryStandings({ entries, total }: StandingsProps) {
  return (
    <>
      <ol className={styles.medals} aria-label="勝利回数ランキング" data-large={total >= 10000}>
        {entries.map((entry, index) => (
          <li
            key={index}
            value={entry.rank}
            data-persona={entry.avatar.fallbackVariant}
            data-first={entry.rank === 1 && total > 0}
          >
            <VictoryPortrait entry={entry} total={total} />
            <div className={styles.tally}>
              <div className={styles.winnerName}>
                {total > 0 && <span className={paper.rank}>{entry.rank}位</span>}
                <h3>
                  <RankingName name={entry.displayName} />
                </h3>
              </div>
              <div className={styles.value}>
                <strong>{entry.count.toLocaleString("ja-JP")}</strong>勝
              </div>
              <div className={styles.share}>全勝利の{shareLabel(entry.count, total)}</div>
            </div>
          </li>
        ))}
      </ol>
      <div className={styles.gapNote}>
        <VictoryDifference entries={entries} total={total} />
      </div>
    </>
  );
}

export function RankingColumn({
  variant,
  entries,
  query,
}: {
  readonly variant: "wins" | "requests";
  readonly entries: readonly RankingEntry[];
  readonly query: UseQueryResult<RankingsResponse>;
}) {
  const wins = variant === "wins";
  const title = wins ? "勝利回数" : "依頼回数";
  const total = entries.reduce((sum, entry) => sum + entry.count, 0);
  const error = query.error instanceof RecordsApiError ? query.error : undefined;
  const preparing = error?.status === 503 && error.code === "INSIGHTS_UNAVAILABLE";

  return (
    <section
      id={variant}
      tabIndex={-1}
      className={`${wins ? styles.wins : styles.requests} ${motion.routeMotionItem}`}
      style={routeMotionDelay(wins ? 60 : 100)}
      aria-labelledby={`${variant}-ranking-title`}
      aria-busy={query.isPending}
    >
      <RankingHeader
        id={`${variant}-ranking-title`}
        title={title}
        description={
          entries.length > 0 && (
            <output
              className={styles.description}
              aria-label={`${title}ランキングの${wins ? "合計" : "上位合計"}`}
            >
              {wins ? "全" : `上位${entries.length}人で`}
              {total.toLocaleString("ja-JP")}
              {wins ? "勝" : "回"}
            </output>
          )
        }
      >
        {query.data && <RankingTime value={query.data.generatedAt} />}
      </RankingHeader>
      {query.isPending && (
        <p className={paper.status} aria-live="polite">
          集計結果を読み込んでいます。
        </p>
      )}
      {preparing && (
        <output className={paper.status}>
          <strong>集計を準備しています</strong>
          <span>最初の集計が終わるまで、しばらくお待ちください。</span>
        </output>
      )}
      {query.isError && !preparing && (
        <RankingError
          title={
            query.data ? "ランキングを更新できませんでした" : "ランキングを読み込めませんでした"
          }
          message={error?.message ?? "通信状態を確認してください。"}
          retry={() => void query.refetch()}
        />
      )}
      {query.data &&
        (entries.length === 0 ? (
          <p className={paper.status}>
            <strong>まだ集計対象がありません</strong>
            <span>完了した議論が記録されると、ここに表示されます。</span>
          </p>
        ) : wins ? (
          <VictoryStandings entries={entries} total={total} />
        ) : (
          <RequestTable entries={entries} total={total} />
        ))}
    </section>
  );
}
