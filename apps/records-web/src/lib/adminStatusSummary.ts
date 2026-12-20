import type {
  AdminAlarmCode,
  AdminHealthState,
  AdminService,
  AdminStatusResponse,
} from "../api/types";

type StatusSection = AdminStatusResponse["sections"][number];
type MetricValues = ReadonlyMap<string, StatusSection["metrics"][number]["value"]>;

export const SERVICE_PRESENTATION: Readonly<
  Record<AdminService, { readonly name: string; readonly purpose: string }>
> = {
  ecs: { name: "ECS", purpose: "コンテナ実行基盤" },
  ecr: { name: "ECR", purpose: "コンテナイメージ" },
  inspector: { name: "Inspector", purpose: "脆弱性検査" },
  s3: { name: "S3", purpose: "オブジェクト保管" },
  dynamodb: { name: "DynamoDB", purpose: "データストア" },
  lambda: { name: "Lambda", purpose: "サーバーレス処理" },
  cloudfront: { name: "CloudFront", purpose: "Web配信" },
  sqs: { name: "SQS", purpose: "非同期処理・失敗イベント" },
  apigateway: { name: "API Gateway", purpose: "APIの受付" },
  eventbridge: { name: "EventBridge", purpose: "定期・イベント配信" },
  cloudformation: { name: "CloudFormation", purpose: "スタック管理" },
  sns: { name: "SNS", purpose: "運用通知" },
  ssm: { name: "Parameter Store", purpose: "設定の管理" },
  cost_governance: { name: "Cost Management", purpose: "予算・異常検知" },
  signer: { name: "Signer", purpose: "コンテナ署名" },
  external: { name: "External APIs", purpose: "外部集計" },
};

export const HEALTH_LABELS: Readonly<Record<AdminHealthState, string>> = {
  healthy: "正常",
  warning: "注意",
  critical: "異常",
  unknown: "未確認",
};

export const ALARM_LABELS: Readonly<Record<AdminAlarmCode, string>> = {
  "bot-not-ready": "Discord Botの準備未完了",
  "heartbeat-stale": "Runtime heartbeatの停止",
  "ingress-runtime-mismatch": "受付待ちとRuntime起動状態の不一致",
  "idle-still-running": "待機中Runtimeの停止遅延",
  "reconciler-failure": "Runtime調整処理の失敗",
  "status-publish-failure": "Discord状態通知の失敗",
  "outbox-backlog": "送信待ちイベントの滞留",
  "dynamo-db-throttle": "DynamoDBのスロットリング",
};

export const HEALTH_ORDER = ["critical", "warning", "unknown", "healthy"] as const;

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

function storageWarning(values: MetricValues, summary: string): string {
  for (const [key, label] of Object.entries({
    web: "Webサイト",
    media: "画像",
    release: "リリース成果物",
    memorial_upload: "メモリアル原本",
  })) {
    if (values.get(`${key}_public_access_blocked`) === false) {
      return `${label}の公開ブロック設定を確認してください。`;
    }
    if (values.get(`${key}_encrypted`) === false) return `${label}の暗号化設定を確認してください。`;
    const versioning = values.get(`${key}_versioning`);
    if (
      key === "memorial_upload"
        ? versioning === "Enabled"
        : versioning === "Disabled" || versioning === "Suspended"
    ) {
      return `${label}のバージョン管理設定を確認してください。`;
    }
  }
  for (const key of ["memorial_upload_expiration_days", "memorial_upload_abort_days"]) {
    const days = values.get(key);
    if (typeof days === "number" && days !== 1) {
      return "メモリアル原本の自動削除設定を確認してください。";
    }
  }
  return summary;
}

function budgetWarning(values: MetricValues, critical: boolean): string {
  const budgets = { project: "シッテムの箱", account: "AWSアカウント" };
  // The collector returns exact decimal strings. Compare whole percentages without rounding up.
  function atLeast(period: "forecast" | "actual", threshold: number): string {
    return Object.entries(budgets)
      .filter(([key]) => {
        const percent = String(values.get(`${key}_${period}_percent`));
        return /^\d+(?:\.\d+)?$/u.test(percent) && Number(percent.split(".")[0]) >= threshold;
      })
      .map(([, label]) => label)
      .join("・");
  }
  const spent = atLeast("actual", critical ? 100 : 80);
  if (critical) {
    return spent
      ? `${spent}の予算使用率が100%に達しました。`
      : "予算の実績使用率を確認してください。";
  }
  const forecast = atLeast("forecast", 100);
  if (forecast) return `${forecast}の予算使用率が100%に達する見込みです。`;
  if (spent) return `${spent}の予算使用率が80%に達しました。`;
  for (const [key, label] of Object.entries(budgets)) {
    if (values.get(`${key}_health`) === "UNHEALTHY") return `${label}の予算に問題があります。`;
  }
  const total = values.get("anomaly_subscribers");
  const confirmed = values.get("anomaly_confirmed_subscribers");
  if (total === 0) return "費用異常の通知先が未登録です。";
  if (typeof total === "number" && typeof confirmed === "number" && confirmed < total) {
    return `費用異常の通知先が${total - confirmed}件未確認です。`;
  }
  return "予算の使用率と費用異常の通知設定を確認してください。";
}

export function dailyFailures(section: StatusSection): string {
  if (section.state !== "warning" && section.state !== "critical") return "";
  if (
    section.service === "apigateway" &&
    section.metrics.some(
      ({ name, value }) => name === "student_gacha_route_registered" && value === false,
    )
  )
    return "";
  const labels = DAY_FAILURES[section.service];
  return labels ? counts(section, labels) : "";
}

export function serviceSummary(section: StatusSection): string {
  const { service, summary, state } = section;
  if (service === "ecs" && summary === "IDLE") return "Scale-to-Zeroで待機しています。";
  if (state !== "warning" && state !== "critical") return summary;
  if (service === "dynamodb") {
    return summary.replace("DynamoDB throttle", "DynamoDBのスロットリング");
  }
  const values = new Map(section.metrics.map(({ name, value }) => [name, value]));
  if (service === "s3") return storageWarning(values, summary);
  if (service === "cost_governance") return budgetWarning(values, state === "critical");
  if (service === "sqs") {
    const backlogs = SQS_QUEUES.filter(
      (queue) => queue.dlq && queueCountKeys(queue).some((key) => Number(values.get(key)) > 0),
    );
    if (backlogs.length === 1) {
      const [queue] = backlogs;
      const waiting = values.get(queue.waiting);
      if (typeof waiting === "number" && waiting > 0) {
        const age = values.get(`${queue.prefix}oldest_message_age_seconds`);
        const seconds = typeof age === "string" && /^\d+(?:\.\d+)?$/u.test(age) ? Number(age) : age;
        const oldest =
          typeof seconds === "number" && Number.isFinite(seconds)
            ? `（最古${seconds.toLocaleString("ja-JP")}秒）`
            : "";
        return `${queue.label}の失敗キューに待機${waiting.toLocaleString("ja-JP")}件${oldest}`;
      }
    }
    if (backlogs.length > 0)
      return `${backlogs.map((queue) => queue.label).join("、")}の失敗キューに残件があります。`;
  }
  if (service === "inspector") {
    const findings = counts(section, {
      active_critical: "重大",
      active_high: "高",
      active_medium: "中",
      active_low: "低",
      active_untriaged: "未分類",
    });
    const images = section.details?.kind === "inspector" ? section.details.images.length : 0;
    const detected = !findings
      ? ""
      : images > 1
        ? `脆弱性（全${images}イメージ）　${findings}`
        : `脆弱性の検出（${findings}）`;
    const total = values.get("coverage_count");
    const active = values.get("coverage_active");
    if (!detected && total === 0) return "検査対象のイメージがありません。";
    if (typeof total === "number" && typeof active === "number" && active < total) {
      return [detected, `${total}件中${active}件で検査が有効です。`].filter(Boolean).join("。");
    }
    return detected || "検査対象のイメージと検査状態を確認してください。";
  }
  if (service === "apigateway" && values.get("student_gacha_route_registered") === false) {
    return summary;
  }
  const events = dailyFailures(section);
  if (events) return `直近24時間に${events}が発生しました。`;
  return CHECKS[service] ?? summary;
}
