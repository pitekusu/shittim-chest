import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { getCosts, jpyMicros } from "../api/costs";
import { RecordsApiError } from "../api/http";
import type { CostPeriod, CostsResponse, OpenAICostLine } from "../api/types";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { routeMotionDelay } from "../lib/routePresentation";
import common from "../styles/common.module.css";
import styles from "../styles/costs.module.css";
import paper from "../styles/editorialPaper.module.css";
import motion from "../styles/routeMotion.module.css";
import { cues, RankingNumber, revealBar, useRankingReveal } from "./RankingEntrance";
import {
  DisclosureMark,
  RankingError,
  RankingHeader,
  RankingOptions,
  RankingTime,
} from "./RankingParts";

const periods = [
  ["week", "直近7日"],
  ["month", "今月"],
  ["all", "全期間"],
] as const;
const categories = [
  ["fargate", "Fargate"],
  ["lambda", "Lambda"],
  ["dynamodb", "DynamoDB"],
  ["s3", "S3"],
  ["otherAws", "その他AWS"],
  ["openai", "OpenAI"],
] as const satisfies readonly (readonly [keyof CostsResponse["breakdown"], string])[];

export function CostDashboard() {
  const [period, setPeriod] = useState<CostPeriod>("week");
  const costs = useQuery({
    queryKey: ["costs", period],
    queryFn: ({ signal }) => getCosts(period, signal),
  });
  useAuthenticationRecovery(costs.error);
  const apiError = costs.error instanceof RecordsApiError ? costs.error : undefined;
  const { data } = costs;
  return (
    <section
      id="cost"
      tabIndex={-1}
      className={`${styles.cost} ${motion.routeMotionItem}`}
      data-route-motion-terminal=""
      style={routeMotionDelay(100)}
      aria-labelledby="cost-dashboard-title"
      aria-busy={costs.isPending}
    >
      <RankingHeader
        id="cost-dashboard-title"
        title="概算費用"
        description={data?.updatedAt && <RankingTime value={data.updatedAt} label="最終更新" />}
      >
        <RankingOptions
          name="cost-period"
          label="費用の集計期間"
          options={periods}
          value={period}
          onChange={setPeriod}
        />
      </RankingHeader>
      {costs.isPending && (
        <p className={paper.status} aria-live="polite">
          費用を読み込んでいます。
        </p>
      )}
      {costs.error && (
        <RankingError
          title="費用を取得できません"
          message={apiError?.message ?? "通信状態を確認してください。"}
          retry={() => void costs.refetch()}
        />
      )}
      {data &&
        (data.status === "unavailable" ? (
          <output className={paper.status}>
            <strong>費用を取得できません</strong>
            <span>有効な日次換算値がまだありません。</span>
          </output>
        ) : (
          <CostBreakdown key={period} data={data} />
        ))}
    </section>
  );
}

function CostBreakdown({ data }: { readonly data: CostsResponse }) {
  const reveal = useRankingReveal();
  const {
    openaiSubscriptionCredit: credit,
    openaiBreakdown: lines,
    openaiNextSubscriptionCredit: next,
  } = data;
  const total = Number(data.total);
  const items = categories.flatMap(([key, label]) => {
    const amount = data.breakdown[key];
    if (amount === undefined) return [];
    const share = total > 0 ? (Number(amount) / total) * 100 : 0;
    return [{ key, label, amount: roundedYen(amount), share }];
  });

  return (
    <div className={styles.body}>
      <div>
        <div className={styles.total}>
          <strong>概算合計</strong>
          <output aria-label="概算合計">
            <RankingNumber cue={cues.cost} format="yen" value={roundedYen(data.total)} />
          </output>
        </div>
        <div className={styles.range}>
          <span>
            <time dateTime={data.startDate}>{formatCalendarDate(data.startDate)}</time>〜<wbr />
            <time dateTime={data.endDate}>{formatCalendarDate(data.endDate)}</time>
          </span>
          {data.status === "partial" && <b>一部集計中</b>}
        </div>
        {total > 0 && (
          <div className={styles.chart} aria-hidden="true" ref={reveal?.(cues.cost, revealBar)}>
            {items.map(
              ({ key, share }) =>
                share > 0 && <span key={key} data-kind={key} style={{ flexGrow: share }} />,
            )}
          </div>
        )}
      </div>
      <div className={styles.expenses}>
        <table>
          <caption className={common.visuallyHidden}>費用の内訳</caption>
          <thead>
            <tr>
              <th scope="col">内訳</th>
              <th scope="col">割合</th>
              <th scope="col">金額</th>
            </tr>
          </thead>
          <tbody>
            {items.map(({ key, label, amount, share }, index) => (
              <tr data-kind={key} key={key}>
                <th scope="row">
                  <span>{label}</span>
                </th>
                <td>
                  {share > 0 && share < 1 ? (
                    "1%未満"
                  ) : (
                    <RankingNumber cue={cues.expense(index)} value={Math.round(share)} suffix="%" />
                  )}
                </td>
                <td>
                  <RankingNumber cue={cues.expense(index)} format="yen" value={amount} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className={styles.credit}>
          {credit && /[1-9]/u.test(credit) && (
            <p>
              OpenAIの料金にChatGPT特典を約
              <span className={paper.quantity}>{formatJpy(credit)}</span>充当しました。
            </p>
          )}
          {next && (
            <p>
              次回のChatGPT特典付与予定は
              <time dateTime={next.date}>{formatCalendarDate(next.date)}</time>
              <span className={paper.quantity}>（${next.amountUsd}）です。</span>
            </p>
          )}
        </div>
        {lines && lines.length > 0 && <OpenAICostDetails lines={lines} />}
      </div>
      <p className={`${styles.note} ${common.japaneseProse}`}>
        米ドル分は<span className={paper.quantity}>Frankfurter v2</span>
        の日次レートで円換算しています。
        <br />
        <span className={paper.quantity}>Route 53</span>の共有固定費は含みません。
      </p>
    </div>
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
    <details className={styles.detail}>
      <summary>
        <DisclosureMark />
        モデル別の内訳
      </summary>
      <div className={styles.detailHead}>
        <span>
          ChatGPT特典
          <wbr />
          適用前
        </span>
        <strong>{formatJpy(sum(lines))}</strong>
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

function roundedYen(value: string | bigint): bigint {
  const micros = typeof value === "bigint" ? value : jpyMicros(value);
  return (micros + 999_999n) / 1_000_000n;
}

function formatJpy(value: string | bigint): string {
  return `¥${roundedYen(value).toLocaleString("ja-JP")}`;
}

function formatCalendarDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return value;
  return Number(match[1]) + "年" + Number(match[2]) + "月" + Number(match[3]) + "日";
}
