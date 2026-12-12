import type { AdminStatusResponse } from "../api/types";

type StatusSection = AdminStatusResponse["sections"][number];

export const SQS_QUEUES = [
  {
    prefix: "illustration_",
    label: "勝者イラスト",
    dlq: false,
    waiting: "illustration_visible_messages",
  },
  { prefix: "memorial_", label: "メモリアル", dlq: false, waiting: "memorial_queued_messages" },
  { prefix: "momotalk_", label: "モモトーク", dlq: false, waiting: "momotalk_visible_messages" },
  {
    prefix: "mobile_push_",
    label: "Android通知",
    dlq: false,
    waiting: "mobile_push_visible_messages",
  },
  { prefix: "", label: "記録・親愛度投影", dlq: true, waiting: "visible_messages" },
  {
    prefix: "illustration_dlq_",
    label: "勝者イラスト",
    dlq: true,
    waiting: "illustration_dlq_visible_messages",
  },
  {
    prefix: "memorial_dlq_",
    label: "メモリアル",
    dlq: true,
    waiting: "memorial_dlq_visible_messages",
  },
  {
    prefix: "momotalk_dlq_",
    label: "モモトーク",
    dlq: true,
    waiting: "momotalk_dlq_visible_messages",
  },
  {
    prefix: "mobile_push_dlq_",
    label: "Android通知",
    dlq: true,
    waiting: "mobile_push_dlq_visible_messages",
  },
] as const;

export function queueCountKeys(queue: (typeof SQS_QUEUES)[number]) {
  return [queue.waiting, `${queue.prefix}inflight_messages`, `${queue.prefix}delayed_messages`];
}

const DAY_FAILURES: Partial<Record<StatusSection["service"], Record<string, string>>> = {
  lambda: { day_errors: "エラー", day_throttles: "実行の抑制" },
  apigateway: { day_5xx: "5xxエラー" },
  eventbridge: { day_failures: "配信失敗" },
  sns: { day_failed: "通知失敗" },
};

// Some collectors return the same completion text for healthy and warning snapshots.
const CHECKS: Partial<Record<StatusSection["service"], string>> = {
  lambda: "関数の稼働状況・更新結果・エラーを確認してください。",
  apigateway: "APIの応答とエラーを確認してください。",
  eventbridge: "定期実行の設定と配信状況を確認してください。",
  sns: "運用通知の購読と配信状況を確認してください。",
  cloudfront: "Web配信の状態と証明書の有効期限を確認してください。",
  cost_governance: "予算の使用率と費用異常の通知設定を確認してください。",
  signer: "署名プロファイルの状態と署名方式を確認してください。",
};

function counts(section: StatusSection, labels: Record<string, string>): string {
  const parts: string[] = [];
  for (const [key, label] of Object.entries(labels)) {
    const values = section.metrics
      .filter(({ name }) => name === key || name.endsWith(`_${key}`))
      .map(({ value }) => value);
    if (!values.every((value) => typeof value === "number")) continue;
    const total = values.reduce((sum, value) => sum + value, 0);
    if (total > 0) parts.push(`${label}${total.toLocaleString("ja-JP")}件`);
  }
  return parts.join("、");
}

export function serviceSummary(section: StatusSection): string {
  const { service, summary, state } = section;
  if (service === "ecs" && summary === "IDLE") return "Scale-to-Zeroで待機しています。";
  if (state !== "warning" && state !== "critical") return summary;
  if (service === "dynamodb") {
    return summary.replace("DynamoDB throttle", "DynamoDBのスロットリング");
  }
  if (service === "sqs") {
    const values = new Map(section.metrics.map(({ name, value }) => [name, value]));
    const backlogs = SQS_QUEUES.filter(
      (queue) => queue.dlq && queueCountKeys(queue).some((key) => Number(values.get(key)) > 0),
    ).map((queue) => queue.label);
    if (backlogs.length > 0) return `${backlogs.join("、")}の失敗キューに残件があります。`;
  }
  if (service === "inspector") {
    const findings = counts(section, {
      active_critical: "重大",
      active_high: "高",
      active_medium: "中",
      active_low: "低",
      active_untriaged: "未分類",
    });
    return findings
      ? `脆弱性の検出（${findings}）`
      : "検査対象のイメージと検査状態を確認してください。";
  }
  if (
    service === "apigateway" &&
    section.metrics.some(
      ({ name, value }) => name === "student_gacha_route_registered" && value === false,
    )
  ) {
    return summary;
  }
  const labels = DAY_FAILURES[service];
  const events = labels ? counts(section, labels) : "";
  if (events) return `直近24時間に${events}が発生しました。`;
  return CHECKS[service] ?? summary;
}
