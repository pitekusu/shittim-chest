import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { getAdminStatus, refreshAdminStatus } from "../api/adminStatus";
import { RecordsApiError } from "../api/http";
import type {
  AdminAlarmCode,
  AdminHealthState,
  AdminService,
  AdminStatusResponse,
} from "../api/types";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { AdminPanelState as PanelState } from "../components/AdminPanelState";
import { formatCompletedDateTime } from "../lib/dateTime";
import adminStyles from "../styles/admin.module.css";
import commonStyles from "../styles/common.module.css";
import routeStyles from "../styles/routeMotion.module.css";

type AdminStatusSection = AdminStatusResponse["sections"][number];
type AdminStatusMetric = AdminStatusSection["metrics"][number];

const SERVICE_PRESENTATION: Readonly<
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
  apigateway: { name: "API Gateway", purpose: "API入口" },
  eventbridge: { name: "EventBridge", purpose: "定期・イベント配信" },
  cloudformation: { name: "CloudFormation", purpose: "Stack管理" },
  sns: { name: "SNS", purpose: "運用通知" },
  ssm: { name: "Parameter Store", purpose: "設定準備" },
  cost_governance: { name: "Cost Management", purpose: "予算・異常検知" },
  signer: { name: "Signer", purpose: "コンテナ署名" },
  external: { name: "External APIs", purpose: "外部集計" },
};

const HEALTH_LABELS: Readonly<Record<AdminHealthState, string>> = {
  healthy: "正常",
  warning: "注意",
  critical: "異常",
  unknown: "未確認",
};

const SERVICE_ORDER: readonly AdminService[] = [
  "ecs",
  "ecr",
  "inspector",
  "s3",
  "dynamodb",
  "lambda",
  "cloudfront",
  "sqs",
  "apigateway",
  "eventbridge",
  "cloudformation",
  "sns",
  "signer",
  "ssm",
  "cost_governance",
  "external",
];

const SERVICE_ORDER_INDEX = new Map(
  SERVICE_ORDER.map((service, index) => [service, index] as const),
);

const ALARM_LABELS: Readonly<Record<AdminAlarmCode, string>> = {
  "bot-not-ready": "Discord Botの準備未完了",
  "heartbeat-stale": "Runtime heartbeatの停止",
  "ingress-runtime-mismatch": "受付待ちとRuntime起動状態の不一致",
  "idle-still-running": "待機中Runtimeの停止遅延",
  "reconciler-failure": "Runtime調整処理の失敗",
  "status-publish-failure": "Discord状態通知の失敗",
  "outbox-backlog": "送信待ちイベントの滞留",
  "dynamo-db-throttle": "DynamoDBのスロットリング",
};

const INSPECTOR_SEVERITIES = [
  { key: "total", label: "合計" },
  { key: "critical", label: "重大" },
  { key: "high", label: "高" },
  { key: "medium", label: "中" },
  { key: "low", label: "低" },
  { key: "untriaged", label: "未分類" },
] as const;

const SIMPLE_METRICS: Readonly<
  Partial<Record<AdminService, readonly { readonly name: string; readonly label: string }[]>>
> = {
  inspector: [
    { name: "active_critical", label: "重大" },
    { name: "active_high", label: "高" },
    { name: "active_medium", label: "中" },
    { name: "active_low", label: "低" },
    { name: "active_untriaged", label: "未分類" },
    { name: "coverage_active", label: "検査対象" },
    { name: "last_scanned_at", label: "最終検査日時" },
  ],
  cloudfront: [
    { name: "enabled", label: "配信" },
    { name: "deployment_status", label: "デプロイ状態" },
    { name: "tls_policy", label: "TLSポリシー" },
    { name: "certificate_key_algorithm", label: "証明書鍵" },
    { name: "certificate_expires_at", label: "証明書期限" },
    { name: "hour_requests", label: "直近1時間のリクエスト" },
    { name: "hour_4xx_rate", label: "4xx率" },
    { name: "hour_5xx_rate", label: "5xx率" },
  ],
  sns: [
    { name: "confirmed_subscriptions", label: "確認済み購読" },
    { name: "pending_subscriptions", label: "確認待ち購読" },
    { name: "day_delivered", label: "24時間の配信" },
    { name: "day_failed", label: "24時間の失敗" },
  ],
};

const S3_RESOURCES = [
  { key: "web", label: "Webサイト" },
  { key: "media", label: "画像" },
  { key: "release", label: "リリース成果物" },
  { key: "memorial_upload", label: "メモリアル原本" },
] as const;

const STUDENT_GACHA_ASSETS = [
  { name: "student_gacha_roster_present", label: "生徒名簿" },
  { name: "student_gacha_loading_gif_present", label: "待機GIF" },
  { name: "student_gacha_layout_present", label: "募集画面の構図" },
  { name: "student_gacha_school_logos_present", label: "学校ロゴ" },
  { name: "student_gacha_reference_a_present", label: "参照肖像A" },
  { name: "student_gacha_reference_b_present", label: "参照肖像B" },
  { name: "student_gacha_reference_c_present", label: "参照肖像C" },
] as const;

const SQS_QUEUES = [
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

const DYNAMODB_RESOURCES = [
  { key: "debate", label: "議論" },
  { key: "archive", label: "議事録" },
  { key: "statistics", label: "統計" },
  { key: "session", label: "セッション" },
] as const;

const LAMBDA_RESOURCES = [
  { key: "discord_ingress", label: "Discord受付" },
  { key: "discord_status", label: "Discord状態通知" },
  { key: "image_admission", label: "イメージ審査" },
  { key: "runtime_reconciler", label: "Runtime調整" },
  { key: "records_projector", label: "記録・親愛度投影" },
  { key: "records_illustration_worker", label: "勝者イラスト生成・議事録公開" },
  { key: "records_backfill", label: "過去記録取込" },
  { key: "records_auth", label: "認証API" },
  { key: "records_read", label: "閲覧API" },
  { key: "records_ogp", label: "議論プレビュー画像" },
  { key: "records_ranking", label: "ランキング・親愛度集計" },
  { key: "records_cost", label: "費用集計" },
  { key: "records_inspector_translation", label: "脆弱性概要翻訳" },
  { key: "records_memorial_api", label: "メモリアルロビーAPI" },
  { key: "records_memorial_worker", label: "メモリアル生成" },
  { key: "records_momotalk_collector", label: "モモトーク週次集計" },
  { key: "records_momotalk_worker", label: "モモトーク生成" },
  { key: "records_momotalk_announcement", label: "モモトーク公開通知" },
  { key: "records_mobile_push_worker", label: "Android議論通知" },
  { key: "records_mobile_debate_api", label: "Android議論受付・進捗API" },
  { key: "records_admin_status", label: "管理状態API" },
  { key: "records_admin_config", label: "プロンプト管理API" },
] as const;

const TRANSLATION_CACHE_METRIC_NAMES: ReadonlySet<string> = new Set([
  "translation_cache_count",
  "translation_missing_count",
  "translation_last_translated_at",
]);

const API_RESOURCES = [
  { key: "discord", label: "Discord受付" },
  { key: "records", label: "議事録API" },
] as const;

const EVENT_RESOURCES = [
  { key: "runtime", label: "Runtime調整", hasDeliveryMetrics: false },
  { key: "ranking", label: "ランキング・親愛度集計", hasDeliveryMetrics: true },
  { key: "aws_fx", label: "AWS・為替集計", hasDeliveryMetrics: true },
  { key: "openai", label: "OpenAI集計", hasDeliveryMetrics: true },
  { key: "inspector_translation", label: "脆弱性概要翻訳", hasDeliveryMetrics: true },
  { key: "momotalk_weekly", label: "モモトーク週次集計", hasDeliveryMetrics: true },
  { key: "momotalk_continuation", label: "モモトーク生成の再開", hasDeliveryMetrics: true },
  { key: "momotalk_announcement", label: "モモトーク公開通知", hasDeliveryMetrics: true },
  { key: "mobile_push_sweep", label: "Android通知の配送確認", hasDeliveryMetrics: true },
  { key: "abnormal_stop", label: "異常終了通知", hasDeliveryMetrics: true },
] as const;

const STACK_RESOURCES = [
  { key: "stateful", label: "基盤データ" },
  { key: "release_identity", label: "リリース認証" },
  { key: "runtime", label: "討論Runtime" },
  { key: "operations", label: "運用監視" },
  { key: "cost_governance", label: "費用管理" },
  { key: "records_stateful", label: "議事録データ" },
  { key: "records_application", label: "議事録Application" },
  { key: "records_edge", label: "議事録Edge" },
] as const;

const CONFIGURATION_GROUPS = [
  { key: "discord", label: "Discord連携" },
  { key: "runtime", label: "討論Runtime" },
  { key: "records", label: "議事録システム" },
  { key: "cost", label: "費用集計" },
] as const;

const EXTERNAL_SOURCES = [
  { key: "aws", label: "AWS Cost Explorer" },
  { key: "openai", label: "OpenAI Costs" },
  { key: "frankfurter", label: "Frankfurter為替" },
] as const;

interface AdminPageProps {
  readonly csrfToken: string;
}

function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof RecordsApiError ? error.message : fallback;
}

function healthTone(state: AdminHealthState): "normal" | "warning" | "critical" | "unknown" {
  if (state === "healthy") return "normal";
  if (state === "critical") return "critical";
  if (state === "unknown") return "unknown";
  return "warning";
}

function formatMetricValue(name: string, value: AdminStatusMetric["value"]): string {
  if (value === null) return "未取得";
  if (typeof value === "boolean") {
    if (
      name.endsWith("_image_present") ||
      (name.startsWith("student_gacha_") && name.endsWith("_present")) ||
      name === "student_gacha_route_registered"
    ) {
      return value ? "登録済み" : "未登録";
    }
    if (name.endsWith("_initial_complete")) return value ? "完了" : "準備中";
    if (name.endsWith("_fresh")) return value ? "最新" : "要確認";
    if (name === "runtime_prompt_pointer_present" || name === "anomaly_subscription") {
      return value ? "登録済み" : "未登録";
    }
    return value ? "有効" : "無効";
  }
  if (typeof value === "number") {
    if (name.endsWith("_size_bytes")) return formatBytes(value);
    if (name.endsWith("_percent")) return `${value.toLocaleString("ja-JP")}%`;
    if (name === "task_definition_revision") return `rev. ${value.toLocaleString("ja-JP")}`;
    if (name.endsWith("_seconds")) {
      if (name.endsWith("retention_seconds") && value % 86400 === 0) {
        return `${value / 86400}日`;
      }
      return `${value}秒`;
    }
    return value.toLocaleString("ja-JP");
  }
  if (name === "service_status" && value === "ACTIVE") return "有効";
  if (name.endsWith("_at") && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    return formatCompletedDateTime(value);
  }
  if (name.endsWith("_seconds") && /^\d+(?:\.\d+)?$/.test(value)) {
    const seconds = Number(value);
    if (name.endsWith("retention_seconds") && seconds % 86400 === 0) {
      return `${seconds / 86400}日`;
    }
    return `${seconds.toLocaleString("ja-JP")}秒`;
  }
  if (name.endsWith("_percent") && /^\d+(?:\.\d+)?$/.test(value)) return `${value}%`;
  if (name.endsWith("_rate") && /^\d+(?:\.\d+)?$/.test(value)) return `${value}%`;
  if ((name.endsWith("_duration") || name.endsWith("_latency")) && /^\d+(?:\.\d+)?$/.test(value)) {
    return `${Number(value).toLocaleString("ja-JP", { maximumFractionDigits: 3 })} ms`;
  }
  const translated: Readonly<Record<string, string>> = {
    ACTIVE: "稼働中",
    Active: "稼働中",
    AES256: "AES-256",
    COMPLETED: "完了",
    CUSTOM_CAPACITY_PROVIDER: "カスタムCapacity Provider",
    Completed: "完了",
    DOCKER_LIST: "Docker manifest list",
    DOCKER_V2: "Docker image",
    DISABLED: "無効",
    Deployed: "配信済み",
    Disabled: "無効",
    ENABLED: "有効",
    ECS: "ECSローリング更新",
    Enabled: "有効",
    FAILED: "失敗",
    FARGATE: "Fargate On-Demand",
    FARGATE_MIXED: "Fargate混在",
    FARGATE_SPOT: "Fargate Spot",
    HEALTHY: "正常",
    IMMUTABLE: "変更不可",
    IN_PROGRESS: "反映中",
    IN_SYNC: "一致",
    ISSUED: "発行済み",
    KMS: "KMS",
    KMS_DSSE: "KMS二層暗号化",
    MONTHS: "か月",
    MUTABLE: "変更可能",
    NOT_CHECKED: "未検査",
    OCI_IMAGE: "OCI image",
    OCI_INDEX: "OCI image index",
    OTHER: "その他",
    REPLICA: "タスク数制御",
    SIGNATURE: "署名artifact",
    Successful: "正常",
    UPDATE_COMPLETE: "更新完了",
    CREATE_COMPLETE: "作成完了",
    UNHEALTHY: "注意",
    UNKNOWN: "未確認",
    event_pattern: "イベント受信",
    "event pattern": "イベント受信",
    unknown: "未確認",
  };
  return translated[value] ?? value;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "未取得";
  const units = ["B", "KiB", "MiB", "GiB"] as const;
  let amount = value;
  let unitIndex = 0;
  while (amount >= 1024 && unitIndex < units.length - 1) {
    amount /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex === 0 || amount >= 100 ? 0 : amount >= 10 ? 1 : 2;
  return `${amount.toLocaleString("ja-JP", { maximumFractionDigits: digits })} ${units[unitIndex]}`;
}

function metricLookup(
  metrics: readonly AdminStatusMetric[],
): ReadonlyMap<string, AdminStatusMetric> {
  return new Map(metrics.map((metric) => [metric.name, metric]));
}

function metricValue(metrics: ReadonlyMap<string, AdminStatusMetric>, name: string): string {
  const metric = metrics.get(name);
  return formatMetricValue(name, metric?.value ?? null);
}

function metricDays(metrics: ReadonlyMap<string, AdminStatusMetric>, name: string): string {
  const value = metrics.get(name)?.value;
  return typeof value === "number" ? `${value.toLocaleString("ja-JP")}日` : "未取得";
}

function ServiceIcon({ service }: { readonly service: AdminService }): React.JSX.Element {
  const common = {
    className: adminStyles.serviceIconSvg,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (service === "ecs") {
    return (
      <svg {...common}>
        <path d="m12 3 7.5 4.2v8.6L12 20l-7.5-4.2V7.2L12 3Z" />
        <path d="m4.8 7.4 7.2 4.1 7.2-4.1M12 11.5V20" />
      </svg>
    );
  }
  if (service === "ecr") {
    return (
      <svg {...common}>
        <path d="M5 6.5h14v11H5zM8 3.5h8v3H8z" />
        <path d="M8 10h8M8 14h5" />
      </svg>
    );
  }
  if (service === "inspector") {
    return (
      <svg {...common}>
        <path d="M12 3.2 19 6v5.1c0 4.4-2.8 7.7-7 9.7-4.2-2-7-5.3-7-9.7V6l7-2.8Z" />
        <path d="m8.8 12 2 2 4.5-4.5" />
      </svg>
    );
  }
  if (service === "s3") {
    return (
      <svg {...common}>
        <ellipse cx="12" cy="5.5" rx="6.5" ry="2.5" />
        <path d="M5.5 5.5v6c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5v-6M5.5 11.5v6c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5v-6" />
      </svg>
    );
  }
  if (service === "dynamodb") {
    return (
      <svg {...common}>
        <path d="M4 4h16v16H4zM4 9.3h16M4 14.7h16M9.3 4v16" />
      </svg>
    );
  }
  if (service === "lambda") {
    return (
      <svg {...common}>
        <path d="M7 4h4l7 16h-4l-2.2-5H8.5L6 20H2l7-14" />
      </svg>
    );
  }
  if (service === "cloudfront") {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M3.8 12h16.4M12 3.5c2.3 2.4 3.5 5.2 3.5 8.5S14.3 18.1 12 20.5C9.7 18.1 8.5 15.3 8.5 12S9.7 5.9 12 3.5Z" />
      </svg>
    );
  }
  if (service === "apigateway") {
    return (
      <svg {...common}>
        <path d="M5 5h5v5H5zM14 14h5v5h-5z" />
        <path d="M10 7.5h4a3 3 0 0 1 3 3V14M14 16.5h-4a3 3 0 0 1-3-3V10" />
      </svg>
    );
  }
  if (service === "eventbridge") {
    return (
      <svg {...common}>
        <circle cx="6" cy="12" r="2.2" />
        <circle cx="18" cy="6" r="2.2" />
        <circle cx="18" cy="18" r="2.2" />
        <path d="m8 11 7.8-4M8 13l7.8 4" />
      </svg>
    );
  }
  if (service === "cloudformation") {
    return (
      <svg {...common}>
        <path d="m12 3 7 4v10l-7 4-7-4V7l7-4Z" />
        <path d="m5 7 7 4 7-4M12 11v10M8.5 5l7 4" />
      </svg>
    );
  }
  if (service === "sns") {
    return (
      <svg {...common}>
        <path d="M7 9a5 5 0 0 1 10 0c0 5 2 5 2 7H5c0-2 2-2 2-7Z" />
        <path d="M10 19h4M3 7c0-2 1-3 2-4M21 7c0-2-1-3-2-4" />
      </svg>
    );
  }
  if (service === "ssm") {
    return (
      <svg {...common}>
        <path d="M4 5h16v14H4zM8 9h8M8 13h5" />
        <circle cx="17" cy="15.5" r="1.5" />
      </svg>
    );
  }
  if (service === "cost_governance") {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M15.5 8.5c-.7-.8-1.8-1.2-3.1-1.2-1.8 0-3.2.9-3.2 2.2 0 3.5 6.2 1.2 6.2 4.8 0 1.4-1.4 2.4-3.4 2.4-1.5 0-2.8-.5-3.6-1.4M12 5.5v13" />
      </svg>
    );
  }
  if (service === "signer") {
    return (
      <svg {...common}>
        <path d="M12 3.5 18.5 6v5c0 4.2-2.5 7.3-6.5 9.5-4-2.2-6.5-5.3-6.5-9.5V6L12 3.5Z" />
        <path d="m8.7 12.2 2.1 2.1 4.6-4.6" />
      </svg>
    );
  }
  if (service === "external") {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M3.5 12h17M12 3.5c2.1 2.3 3.2 5.1 3.2 8.5S14.1 18.2 12 20.5M16 8h4V4" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M4 7h11M4 12h16M9 17h11" />
      <path d="m12 4 3 3-3 3M12 14l-3 3 3 3" />
    </svg>
  );
}

function SystemSignalIcon(): React.JSX.Element {
  return (
    <svg
      className={adminStyles.systemSignalSvg}
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <circle cx="32" cy="32" r="23" strokeWidth="1.4" />
      <circle cx="32" cy="32" r="15" strokeWidth="1" opacity=".5" />
      <path d="M11 32h11l4-8 8 17 5-10h14" strokeWidth="2.2" strokeLinecap="round" />
      <path d="m50 12 2 4 4 2-4 2-2 4-2-4-4-2 4-2 2-4Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

function StatusLoadingState(): React.JSX.Element {
  const stages = ["実行基盤", "データ", "配信", "運用"] as const;
  return (
    <div className={adminStyles.statusLoading} aria-busy="true">
      <output className={commonStyles.visuallyHidden}>
        AWSの状態を読み込んでいます。16サービスを並列で確認しています。
      </output>
      <div className={adminStyles.statusLoadingVisual} aria-hidden="true">
        <span className={adminStyles.statusLoadingOrbit}>
          <span />
        </span>
        <span className={adminStyles.statusLoadingDiamond} />
      </div>
      <div className={adminStyles.statusLoadingContent}>
        <strong>AWSの状態を読み込んでいます</strong>
        <span>16サービスを並列で確認しています。完了すると自動的に表示が切り替わります。</span>
        <div className={adminStyles.statusLoadingTrack} aria-hidden="true">
          <span />
        </div>
        <ol className={adminStyles.statusLoadingStages} aria-hidden="true">
          {stages.map((stage) => (
            <li key={stage}>
              <span />
              {stage}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function StateBadge({ state }: { readonly state: AdminHealthState }): React.JSX.Element {
  return (
    <span className={adminStyles.stateBadge} data-tone={healthTone(state)}>
      <span className={adminStyles.stateDot} aria-hidden="true" />
      {HEALTH_LABELS[state]}
    </span>
  );
}

function OverviewPanel({
  csrfToken,
  status,
}: {
  readonly csrfToken: string;
  readonly status: UseQueryResult<AdminStatusResponse>;
}): React.JSX.Element {
  const client = useQueryClient();
  const refresh = useMutation({
    mutationFn: () => refreshAdminStatus(csrfToken, newIdempotencyKey()),
    onSuccess: (response) => client.setQueryData(["admin", "status"], response),
  });
  useAuthenticationRecovery(refresh.error);
  const data = status.data;
  const state = data?.overall.state ?? "unknown";
  const activeAlarms = data?.overall.activeAlarms ?? [];
  const alarmCount = (data?.overall.criticalAlarms ?? 0) + (data?.overall.warningAlarms ?? 0);
  return (
    <section
      className={`${adminStyles.adminPanel} ${adminStyles.overviewPanel}`}
      id="admin-overview"
      aria-labelledby="overview-title"
    >
      <header className={adminStyles.panelHeader}>
        <div>
          <p className={adminStyles.panelEyebrow} lang="en">
            OVERVIEW
          </p>
          <h2 id="overview-title">現在の状態</h2>
        </div>
        <div className={adminStyles.panelActions}>
          <button
            className={`${commonStyles.secondaryButton} ${adminStyles.refreshButton}`}
            type="button"
            disabled={refresh.isPending || status.isFetching}
            data-busy={refresh.isPending || undefined}
            onClick={() => refresh.mutate()}
          >
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.7" />
            </svg>
            {refresh.isPending ? "更新しています" : "状態を更新"}
          </button>
        </div>
      </header>
      <div className={adminStyles.overviewBody}>
        <div className={adminStyles.systemSignal} data-tone={healthTone(state)}>
          <span className={adminStyles.systemSignalIcon}>
            <SystemSignalIcon />
          </span>
          <div>
            <span className={adminStyles.systemSignalLabel}>システム全体</span>
            <StateBadge state={state} />
          </div>
        </div>
        <dl className={adminStyles.overviewStats}>
          <div className={adminStyles.overviewStat} data-tone="warning">
            <dt>
              <span className={adminStyles.overviewStatIcon} aria-hidden="true">
                !
              </span>
              警告アラーム
            </dt>
            <dd>{data?.overall.warningAlarms ?? "—"}</dd>
          </div>
          <div className={adminStyles.overviewStat} data-tone="critical">
            <dt>
              <span className={adminStyles.overviewStatIcon} aria-hidden="true">
                ×
              </span>
              重大アラーム
            </dt>
            <dd>{data?.overall.criticalAlarms ?? "—"}</dd>
          </div>
          <div className={adminStyles.overviewStat} data-tone="time">
            <dt>
              <span className={adminStyles.overviewStatIcon} aria-hidden="true">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 6v6l4 2" />
                </svg>
              </span>
              情報の鮮度
            </dt>
            <dd className={adminStyles.overviewFreshness}>
              <span>
                {data
                  ? data.stale
                    ? "期限超過"
                    : data.overall.partial
                      ? "一部未確認"
                      : "最新"
                  : "未確認"}
              </span>
              {data && (
                <time dateTime={data.generatedAt}>
                  {formatCompletedDateTime(data.generatedAt)} 取得
                </time>
              )}
            </dd>
          </div>
        </dl>
      </div>
      {refresh.isPending && data && (
        <output className={adminStyles.refreshProgress}>
          <span aria-hidden="true" />
          最新のAWS状態を確認しています。
        </output>
      )}
      {refresh.isError && (
        <PanelState
          title="状態を更新できませんでした"
          message={errorMessage(refresh.error, "直前に取得した状態を表示しています。")}
        />
      )}
      {data && (data.stale || data.overall.partial) && (
        <output className={adminStyles.statusNotice}>
          {data.stale
            ? "取得済み情報の有効期限を過ぎています。"
            : "一部のサービスを確認できませんでした。取得できた状態だけを表示しています。"}
        </output>
      )}
      {activeAlarms.length > 0 && (
        <section className={adminStyles.activeAlarms} aria-labelledby="active-alarms-title">
          <header>
            <div>
              <span className={adminStyles.activeAlarmPulse} aria-hidden="true" />
              <h3 id="active-alarms-title">発生中のアラーム</h3>
            </div>
            <span>{activeAlarms.length}件の原因を確認</span>
          </header>
          <ul>
            {activeAlarms.map((alarm) => {
              const service = SERVICE_PRESENTATION[alarm.service];
              return (
                <li key={`${alarm.severity}-${alarm.code}`} data-severity={alarm.severity}>
                  <a href={`#admin-service-${alarm.service}`}>
                    <span className={adminStyles.activeAlarmSeverity}>
                      {alarm.severity === "critical" ? "重大" : "警告"}
                    </span>
                    <strong>{ALARM_LABELS[alarm.code]}</strong>
                    <span>{service.name}を確認 →</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {alarmCount > 0 && activeAlarms.length === 0 && (
        <output className={adminStyles.alarmDetailsPending}>
          アラームの対象サービスを確認しています。
        </output>
      )}
    </section>
  );
}

function SimpleMetricGrid({
  section,
}: {
  readonly section: AdminStatusSection;
}): React.JSX.Element {
  const metrics = metricLookup(section.metrics);
  const definitions = SIMPLE_METRICS[section.service] ?? [];
  return (
    <dl className={adminStyles.metricGrid}>
      {definitions.map((definition) => (
        <div className={adminStyles.metricItem} key={definition.name}>
          <span className={adminStyles.metricMarker} aria-hidden="true" />
          <dt>{definition.label}</dt>
          <dd>{metricValue(metrics, definition.name)}</dd>
        </div>
      ))}
    </dl>
  );
}

/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- Horizontally scrollable data tables need keyboard focus. */
function SqsMetrics({ metrics: source }: { readonly metrics: readonly AdminStatusMetric[] }) {
  const metrics = metricLookup(source);
  return (
    <>
      <section className={adminStyles.tableScroller} aria-label="SQSキュー一覧" tabIndex={0}>
        <table className={`${adminStyles.resourceTable} ${adminStyles.queueTable}`}>
          <caption className={adminStyles.metricNote}>キュー別のメッセージ数</caption>
          <thead>
            <tr>
              <th scope="col">キュー</th>
              <th scope="col">待機</th>
              <th scope="col">処理中</th>
              <th scope="col">遅延</th>
              <th scope="col">最古</th>
            </tr>
          </thead>
          <tbody>
            {SQS_QUEUES.map((queue) => {
              const names = [
                queue.waiting,
                `${queue.prefix}inflight_messages`,
                `${queue.prefix}delayed_messages`,
              ];
              const hasFailedMessages =
                queue.dlq && names.some((name) => Number(metrics.get(name)?.value ?? 0) > 0);
              return (
                <tr key={queue.prefix} data-alert={hasFailedMessages}>
                  <th scope="row">
                    {queue.label}
                    <span className={adminStyles.queueKind}>
                      {queue.dlq
                        ? "失敗キュー / DLQ"
                        : queue.prefix === "mobile_push_"
                          ? "通知キュー"
                          : "生成キュー"}
                    </span>
                    {hasFailedMessages && (
                      <span className={adminStyles.queueAlert}>! 失敗メッセージあり</span>
                    )}
                  </th>
                  {names.map((name, index) => (
                    <td key={name} data-label={["待機", "処理中", "遅延"][index]}>
                      {metricValue(metrics, name)}
                    </td>
                  ))}
                  <td data-label="最古">
                    {metricValue(metrics, `${queue.prefix}oldest_message_age_seconds`)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <p className={adminStyles.metricNote}>
        待機は処理開始前、遅延は指定時間まで待機中の件数です。DLQの残件は確認が必要です。最古はメッセージの経過時間です。
      </p>
      <details className={adminStyles.serviceDisclosure}>
        <summary>暗号化・保存期間を確認</summary>
        <section className={adminStyles.tableScroller} aria-label="SQS保護設定" tabIndex={0}>
          <table
            className={`${adminStyles.resourceTable} ${adminStyles.queueTable} ${adminStyles.queueSettingsTable}`}
          >
            <thead>
              <tr>
                <th scope="col">キュー</th>
                <th scope="col">暗号化</th>
                <th scope="col">保存期間</th>
              </tr>
            </thead>
            <tbody>
              {SQS_QUEUES.map((queue) => (
                <tr key={queue.prefix}>
                  <th scope="row">
                    {queue.label}
                    <span className={adminStyles.queueKind}>
                      {queue.dlq
                        ? "失敗キュー / DLQ"
                        : queue.prefix === "mobile_push_"
                          ? "通知キュー"
                          : "生成キュー"}
                    </span>
                  </th>
                  <td
                    data-label="暗号化"
                    data-alert={metrics.get(`${queue.prefix}encrypted`)?.value === false}
                  >
                    {metricValue(metrics, `${queue.prefix}encrypted`)}
                  </td>
                  <td data-label="保存期間">
                    {metricValue(metrics, `${queue.prefix}retention_seconds`)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </details>
    </>
  );
}
/* oxlint-enable jsx-a11y/no-noninteractive-tabindex */

function signerValidity(metrics: ReadonlyMap<string, AdminStatusMetric>): string {
  const rawValue = metrics.get("validity_value")?.value;
  const rawUnit = metrics.get("validity_unit")?.value;
  if ((typeof rawValue !== "number" && typeof rawValue !== "string") || rawValue === "") {
    return "未取得";
  }
  const value = typeof rawValue === "number" ? rawValue.toLocaleString("ja-JP") : rawValue;
  const units: Readonly<Record<string, string>> = {
    DAYS: "日間",
    MONTHS: "か月間",
    YEARS: "年間",
  };
  const unit = typeof rawUnit === "string" ? units[rawUnit] : undefined;
  return unit === undefined ? `${value}（単位未取得）` : `署名時から${value}${unit}有効`;
}

function SignerMetrics({
  metrics: source,
}: {
  readonly metrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup(source);
  return (
    <dl className={`${adminStyles.metricGrid} ${adminStyles.signerMetricGrid}`}>
      <div className={adminStyles.metricItem}>
        <span className={adminStyles.metricMarker} aria-hidden="true" />
        <dt>署名profile</dt>
        <dd>{metricValue(metrics, "status")}</dd>
      </div>
      <div className={adminStyles.metricItem}>
        <span className={adminStyles.metricMarker} aria-hidden="true" />
        <dt>署名方式</dt>
        <dd>{metricValue(metrics, "platform")}</dd>
      </div>
      <div className={`${adminStyles.metricItem} ${adminStyles.signerValidity}`}>
        <span className={adminStyles.metricMarker} aria-hidden="true" />
        <dt>署名の有効期間</dt>
        <dd>{signerValidity(metrics)}</dd>
      </div>
    </dl>
  );
}

/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- Horizontally scrollable data tables need keyboard focus. */
function EcsMetrics({ section }: { readonly section: AdminStatusSection }): React.JSX.Element {
  const metrics = metricLookup(section.metrics);
  const nextTaskImageTags =
    section.details?.kind === "ecs" ? section.details.nextTaskImageTags : [];
  return (
    <>
      <dl className={adminStyles.readinessGrid}>
        <div>
          <dt>タスク稼働</dt>
          <dd>
            <strong>{metricValue(metrics, "running_count")}</strong>
            <span>／ {metricValue(metrics, "desired_count")} 希望</span>
          </dd>
        </div>
        <div>
          <dt>起動待ち</dt>
          <dd>
            <strong>{metricValue(metrics, "pending_count")}</strong>
            <span> タスク</span>
          </dd>
        </div>
        <div>
          <dt>デプロイ</dt>
          <dd>
            <strong>{metricValue(metrics, "rollout_state")}</strong>
            <span>／失敗 {metricValue(metrics, "failed_task_count")}</span>
          </dd>
        </div>
        <div>
          <dt>進行中の議論</dt>
          <dd>
            <strong>{metricValue(metrics, "active_debates")}</strong>
            <span> 件</span>
          </dd>
        </div>
      </dl>
      <section className={adminStyles.nextTaskImage} aria-label="次回起動タスクのコンテナイメージ">
        <header>
          <span>NEXT</span>
          <strong>次回起動時に使用</strong>
        </header>
        <div className={adminStyles.nextTaskImageLink}>
          <div>
            <span>タスク定義</span>
            <strong>{metricValue(metrics, "task_definition_revision")}</strong>
          </div>
          <span className={adminStyles.nextTaskImageConnector} aria-hidden="true" />
          <div>
            <span>ECRイメージタグ</span>
            {nextTaskImageTags.length > 0 ? (
              <div className={adminStyles.nextTaskEcrTarget}>
                <section
                  className={adminStyles.nextTaskImageTagScroller}
                  aria-label="次回起動時に使用するECRイメージタグ"
                  tabIndex={0}
                >
                  <ImageTagList tags={nextTaskImageTags} />
                </section>
                <a className={adminStyles.nextTaskEcrLink} href="#admin-service-ecr">
                  ECR一覧で確認
                </a>
              </div>
            ) : (
              <strong>未取得</strong>
            )}
          </div>
        </div>
      </section>
      <section
        className={adminStyles.tableScroller}
        aria-label="ECS構成とデプロイ状態"
        tabIndex={0}
      >
        <table className={`${adminStyles.resourceTable} ${adminStyles.wideTable}`}>
          <thead>
            <tr>
              <th scope="col">状態</th>
              <th scope="col">実行基盤</th>
              <th scope="col">基盤バージョン</th>
              <th scope="col">タスク定義</th>
              <th scope="col">制御方式</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{metricValue(metrics, "service_status")}</td>
              <td>{metricValue(metrics, "launch_mode")}</td>
              <td>{metricValue(metrics, "platform_version")}</td>
              <td>{metricValue(metrics, "task_definition_revision")}</td>
              <td>{metricValue(metrics, "scheduling_strategy")}</td>
            </tr>
          </tbody>
        </table>
      </section>
      <dl className={adminStyles.inlineFacts}>
        <div>
          <dt>更新方式</dt>
          <dd>{metricValue(metrics, "deployment_controller")}</dd>
        </div>
        <div>
          <dt>デプロイ数</dt>
          <dd>{metricValue(metrics, "deployment_count")}</dd>
        </div>
        <div>
          <dt>正常稼働率</dt>
          <dd>
            {metricValue(metrics, "minimum_healthy_percent")}～
            {metricValue(metrics, "maximum_percent")}
          </dd>
        </div>
        <div>
          <dt>デプロイ更新</dt>
          <dd>{metricValue(metrics, "deployment_updated_at")}</dd>
        </div>
        <div>
          <dt>デプロイ障害検知</dt>
          <dd>{metricValue(metrics, "circuit_breaker_enabled")}</dd>
        </div>
        <div>
          <dt>自動rollback</dt>
          <dd>{metricValue(metrics, "circuit_breaker_rollback")}</dd>
        </div>
        <div>
          <dt>ECS Exec</dt>
          <dd>{metricValue(metrics, "execute_command_enabled")}</dd>
        </div>
        <div>
          <dt>配送待ち</dt>
          <dd>{metricValue(metrics, "outbox_pending")}</dd>
        </div>
        <div>
          <dt>Runtime Prompt版</dt>
          <dd>{metricValue(metrics, "runtime_prompt_revision")}</dd>
        </div>
        <div>
          <dt>最終応答から</dt>
          <dd>{metricValue(metrics, "heartbeat_age_seconds")}</dd>
        </div>
        {metrics.has("student_gacha_pending") && (
          <div>
            <dt>生徒ガチャの未完了ジョブ</dt>
            <dd>{metricValue(metrics, "student_gacha_pending")}</dd>
          </div>
        )}
      </dl>
    </>
  );
}

function ImageTagList({ tags }: { readonly tags: readonly string[] }): React.JSX.Element {
  const [primaryTag, ...alternateTags] = tags;
  return (
    <span className={adminStyles.imageTagList}>
      <span className={adminStyles.imageTag}>{primaryTag}</span>
      {alternateTags.length > 0 && (
        <span className={adminStyles.alternateImageTags}>
          <span className={adminStyles.alternateImageTagLabel}>同一イメージの別タグ</span>
          <span className={adminStyles.alternateImageTagList}>
            {alternateTags.map((tag) => (
              <span
                className={`${adminStyles.imageTag} ${adminStyles.alternateImageTag}`}
                key={tag}
              >
                {tag}
              </span>
            ))}
          </span>
        </span>
      )}
    </span>
  );
}

function haveSameImageTags(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length || left.length === 0) return false;
  const rightTags = new Set(right);
  return left.every((tag) => rightTags.has(tag));
}

function EcrMetrics({
  section,
  nextTaskImageTags,
}: {
  readonly section: AdminStatusSection;
  readonly nextTaskImageTags: readonly string[];
}): React.JSX.Element {
  const metrics = metricLookup(section.metrics);
  const images = section.details?.kind === "ecr" ? section.details.images : [];
  return (
    <>
      <dl className={adminStyles.readinessGrid}>
        <div>
          <dt>格納イメージ等</dt>
          <dd>
            <strong>{metricValue(metrics, "repository_image_count")}</strong>
            <span> 件</span>
          </dd>
        </div>
        <div>
          <dt>タグ付き</dt>
          <dd>
            <strong>{metricValue(metrics, "repository_tagged_image_count")}</strong>
            <span> 件</span>
          </dd>
        </div>
        <div>
          <dt>タグなし</dt>
          <dd>
            <strong>{metricValue(metrics, "repository_untagged_image_count")}</strong>
            <span> 件</span>
          </dd>
        </div>
        <div>
          <dt>合計容量（概算）</dt>
          <dd>
            <strong>{metricValue(metrics, "repository_total_size_bytes")}</strong>
          </dd>
        </div>
      </dl>
      <section className={adminStyles.tableScroller} aria-label="タグ付きECRイメージ" tabIndex={0}>
        <table className={`${adminStyles.resourceTable} ${adminStyles.ecrTable}`}>
          <thead>
            <tr>
              <th scope="col">タグ</th>
              <th scope="col">形式</th>
              <th scope="col">容量</th>
              <th scope="col">登録日時</th>
              <th scope="col">最終取得記録</th>
            </tr>
          </thead>
          <tbody>
            {images.map((image) => {
              const isNextTaskImage = haveSameImageTags(image.tags, nextTaskImageTags);
              return (
                <tr
                  data-next-task-image={isNextTaskImage || undefined}
                  key={image.tags.join("\u0000")}
                >
                  <th scope="row">
                    <ImageTagList tags={image.tags} />
                    {isNextTaskImage && (
                      <span className={adminStyles.nextTaskEcrBadge}>
                        <span aria-hidden="true" />
                        次回起動時に使用
                      </span>
                    )}
                  </th>
                  <td>{formatMetricValue("image_media_type", image.mediaType)}</td>
                  <td>{formatMetricValue("image_size_bytes", image.sizeBytes)}</td>
                  <td>{formatMetricValue("image_pushed_at", image.pushedAt)}</td>
                  <td>{formatMetricValue("image_last_pulled_at", image.lastPulledAt)}</td>
                </tr>
              );
            })}
            {images.length === 0 && (
              <tr>
                <td className={adminStyles.emptyTableCell} colSpan={5}>
                  タグ付きイメージはありません。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      <dl className={adminStyles.inlineFacts}>
        <div>
          <dt>タグ変更</dt>
          <dd>{metricValue(metrics, "tag_mutability")}</dd>
        </div>
        <div>
          <dt>暗号化</dt>
          <dd>{metricValue(metrics, "encryption_type")}</dd>
        </div>
        <div>
          <dt>登録時基本スキャン</dt>
          <dd>{metricValue(metrics, "scan_on_push")}</dd>
        </div>
        <div>
          <dt>保管庫の作成日時</dt>
          <dd>{metricValue(metrics, "repository_created_at")}</dd>
        </div>
        <div>
          <dt>最新登録</dt>
          <dd>{metricValue(metrics, "repository_latest_pushed_at")}</dd>
        </div>
      </dl>
    </>
  );
}

function inspectorFixLabel(value: "YES" | "NO" | "PARTIAL" | null): string {
  if (value === "YES") return "修正版あり";
  if (value === "PARTIAL") return "一部修正可能";
  if (value === "NO") return "修正版なし";
  return "修正状況未確認";
}

function inspectorScanLabel(value: "ACTIVE" | "INACTIVE" | "UNKNOWN"): string {
  if (value === "ACTIVE") return "有効";
  if (value === "INACTIVE") return "無効";
  return "未確認";
}

function InspectorMetrics({
  section,
}: {
  readonly section: AdminStatusSection;
}): React.JSX.Element {
  const details = section.details?.kind === "inspector" ? section.details : null;
  if (details === null) return <SimpleMetricGrid section={section} />;
  if (details.images.length === 0) {
    return <p className={adminStyles.emptyInspector}>タグ付きイメージの検査結果はありません。</p>;
  }
  return (
    <div className={adminStyles.inspectorImages}>
      {details.images.map((image, imageIndex) => {
        const missingDetails = image.counts.critical + image.counts.high - image.findings.length;
        return (
          <section
            className={adminStyles.inspectorImage}
            aria-labelledby={`inspector-image-${imageIndex}`}
            key={image.tags.join("\u0000")}
          >
            <header className={adminStyles.inspectorImageHeader}>
              <div>
                <span className={adminStyles.inspectorImageLabel}>コンテナイメージ</span>
                <h4 id={`inspector-image-${imageIndex}`}>
                  <ImageTagList tags={image.tags} />
                </h4>
              </div>
              <dl className={adminStyles.inspectorScanMeta}>
                <div>
                  <dt>検査状態</dt>
                  <dd>{inspectorScanLabel(image.scanStatus)}</dd>
                </div>
                <div>
                  <dt>最終検査</dt>
                  <dd>{formatMetricValue("last_scanned_at", image.lastScannedAt)}</dd>
                </div>
              </dl>
            </header>
            <dl className={adminStyles.severityGrid}>
              {INSPECTOR_SEVERITIES.map((severity) => (
                <div data-severity={severity.key} key={severity.key}>
                  <dt>
                    <span aria-hidden="true" />
                    {severity.label}
                  </dt>
                  <dd>{image.counts[severity.key].toLocaleString("ja-JP")}</dd>
                </div>
              ))}
            </dl>
            <div className={adminStyles.findingList}>
              {image.findings.length > 0 && (
                <details
                  className={adminStyles.findingDisclosure}
                  open={image.findings.length <= 6}
                >
                  <summary>
                    <span>重大・高の詳細</span>
                    <strong>{image.findings.length.toLocaleString("ja-JP")}件</strong>
                  </summary>
                  <div className={adminStyles.findingCards}>
                    {image.findings.map((finding, findingIndex) => (
                      <article
                        className={adminStyles.findingCard}
                        data-severity={finding.severity}
                        key={`${finding.severity}-${finding.vulnerabilityId}-${findingIndex}`}
                      >
                        <header className={adminStyles.findingHeader}>
                          <span
                            className={adminStyles.severityBadge}
                            data-severity={finding.severity}
                          >
                            {finding.severity === "critical" ? "重大" : "高"}
                          </span>
                          <div>
                            <span>CVE番号／脆弱性ID</span>
                            <h5>{finding.vulnerabilityId}</h5>
                          </div>
                          <span className={adminStyles.fixBadge}>
                            {inspectorFixLabel(finding.fixAvailable)}
                          </span>
                        </header>
                        <p
                          className={`${adminStyles.findingSummary} ${commonStyles.japaneseText}`}
                          data-pending={finding.summaryJa === null ? "true" : undefined}
                        >
                          {finding.summaryJa ??
                            "Inspectorの説明文をもとに、日本語概要を準備しています。"}
                        </p>
                        <div className={adminStyles.packageGrid}>
                          {finding.affectedPackages.map((affectedPackage) => (
                            <dl
                              className={adminStyles.packageCard}
                              key={`${affectedPackage.name}-${affectedPackage.installedVersion}`}
                            >
                              <div className={adminStyles.packageName}>
                                <dt>影響を受けるパッケージ</dt>
                                <dd>{affectedPackage.name}</dd>
                              </div>
                              <div>
                                <dt>検出バージョン</dt>
                                <dd>{affectedPackage.installedVersion}</dd>
                              </div>
                              <div>
                                <dt>修正版候補</dt>
                                <dd>{affectedPackage.fixedVersion ?? "未確認"}</dd>
                              </div>
                              {affectedPackage.packageManager !== null && (
                                <div>
                                  <dt>パッケージ方式</dt>
                                  <dd>{affectedPackage.packageManager}</dd>
                                </div>
                              )}
                            </dl>
                          ))}
                        </div>
                      </article>
                    ))}
                  </div>
                </details>
              )}
              {image.counts.critical + image.counts.high === 0 && (
                <p className={adminStyles.noCriticalFindings}>
                  重大・高の脆弱性は検出されていません。
                </p>
              )}
              {missingDetails > 0 && (
                <p className={adminStyles.findingDetailNotice}>
                  重大・高のうち{missingDetails.toLocaleString("ja-JP")}
                  件はパッケージ詳細を取得できませんでした。
                </p>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
/* oxlint-enable jsx-a11y/no-noninteractive-tabindex */

function StorageOverview({
  resources,
  metrics,
  daily = false,
}: {
  readonly resources: readonly { readonly key: string; readonly label: string }[];
  readonly metrics: ReadonlyMap<string, AdminStatusMetric>;
  readonly daily?: boolean;
}): React.JSX.Element {
  return (
    <>
      <dl className={adminStyles.storageOverview}>
        {resources.map((resource) => (
          <div key={resource.key}>
            <dt>{resource.label}</dt>
            <dd>{metricValue(metrics, `${resource.key}_size_bytes`)}</dd>
            {daily && (
              <dd className={adminStyles.metricNote}>
                集計日時 {metricValue(metrics, `${resource.key}_size_updated_at`)}
              </dd>
            )}
          </div>
        ))}
      </dl>
      <p className={adminStyles.metricNote}>
        {daily
          ? "日次集計の概算容量です。過去バージョンや未完了アップロード等も含み、直後の変更は反映されません。"
          : "テーブル容量・項目数は約6時間ごとに更新される概算値です。"}
      </p>
    </>
  );
}

function S3Metrics({
  metrics: source,
}: {
  readonly metrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup(source);
  return (
    <>
      <StorageOverview resources={S3_RESOURCES} metrics={metrics} daily />
      <details className={adminStyles.serviceDisclosure}>
        <summary>保護設定・自動削除を確認</summary>
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A horizontally scrollable data table needs keyboard focus. */}
        <section className={adminStyles.tableScroller} aria-label="S3保護設定" tabIndex={0}>
          <table className={adminStyles.resourceTable}>
            <thead>
              <tr>
                <th scope="col">保存先</th>
                <th scope="col">バージョン管理</th>
                <th scope="col">暗号化</th>
                <th scope="col">公開アクセス遮断</th>
                <th scope="col">原本自動削除</th>
              </tr>
            </thead>
            <tbody>
              {S3_RESOURCES.map((resource) => (
                <tr key={resource.key}>
                  <th scope="row">{resource.label}</th>
                  <td>{metricValue(metrics, `${resource.key}_versioning`)}</td>
                  <td>{metricValue(metrics, `${resource.key}_encrypted`)}</td>
                  <td>{metricValue(metrics, `${resource.key}_public_access_blocked`)}</td>
                  <td>
                    {resource.key === "memorial_upload"
                      ? metricDays(metrics, "memorial_upload_expiration_days")
                      : "対象外"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </details>
      {STUDENT_GACHA_ASSETS.some(({ name }) => metrics.has(name)) && (
        <section className={adminStyles.serviceDetail} aria-labelledby="student-gacha-assets-title">
          <h4 id="student-gacha-assets-title">生徒ガチャの素材</h4>
          <dl className={adminStyles.inlineFacts}>
            {STUDENT_GACHA_ASSETS.map(({ name, label }) => (
              <div key={name}>
                <dt>{label}</dt>
                <dd>{metricValue(metrics, name)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}

/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- Horizontally scrollable data tables need keyboard focus. */
function DynamoDbMetrics({
  metrics: source,
  translationMetrics,
}: {
  readonly metrics: readonly AdminStatusMetric[];
  readonly translationMetrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup([...source, ...translationMetrics]);
  const rankingReadyValue = metrics.get("affection_ranking_ready")?.value;
  const rankingFreshValue = metrics.get("affection_ranking_fresh")?.value;
  const seedCompleteValue = metrics.get("affection_seed_complete")?.value;
  const profileCount = metrics.get("affection_profile_count")?.value;
  return (
    <>
      <StorageOverview resources={DYNAMODB_RESOURCES} metrics={metrics} />
      <details className={adminStyles.serviceDisclosure}>
        <summary>テーブル状態・保護設定を確認</summary>
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A horizontally scrollable data table needs keyboard focus. */}
        <section
          className={adminStyles.tableScroller}
          aria-label="DynamoDBテーブル状態"
          tabIndex={0}
        >
          <table className={`${adminStyles.resourceTable} ${adminStyles.wideTable}`}>
            <thead>
              <tr>
                <th scope="col">テーブル</th>
                <th scope="col">状態</th>
                <th scope="col">時点復旧</th>
                <th scope="col">削除保護</th>
                <th scope="col">有効期限</th>
                <th scope="col">項目数</th>
                <th scope="col">スロットル（読／書）</th>
              </tr>
            </thead>
            <tbody>
              {DYNAMODB_RESOURCES.map((resource) => (
                <tr key={resource.key}>
                  <th scope="row">{resource.label}</th>
                  <td>{metricValue(metrics, `${resource.key}_status`)}</td>
                  <td>{metricValue(metrics, `${resource.key}_pitr`)}</td>
                  <td>{metricValue(metrics, `${resource.key}_deletion_protection`)}</td>
                  <td>{metricValue(metrics, `${resource.key}_ttl`)}</td>
                  <td>{metricValue(metrics, `${resource.key}_item_count`)}</td>
                  <td>
                    {metricValue(metrics, `${resource.key}_read_throttles`)}／
                    {metricValue(metrics, `${resource.key}_write_throttles`)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </details>
      <section
        className={adminStyles.serviceDetail}
        aria-labelledby="translation-cache-status-title"
      >
        <h4 id="translation-cache-status-title">脆弱性概要翻訳キャッシュ</h4>
        <dl className={`${adminStyles.metricGrid} ${adminStyles.translationCacheGrid}`}>
          <div className={adminStyles.metricItem}>
            <span className={adminStyles.metricMarker} aria-hidden="true" />
            <dt>翻訳キャッシュ件数</dt>
            <dd>{metricValue(metrics, "translation_cache_count")}</dd>
          </div>
          <div className={adminStyles.metricItem}>
            <span className={adminStyles.metricMarker} aria-hidden="true" />
            <dt>未翻訳件数</dt>
            <dd>{metricValue(metrics, "translation_missing_count")}</dd>
          </div>
          <div className={adminStyles.metricItem}>
            <span className={adminStyles.metricMarker} aria-hidden="true" />
            <dt>最終翻訳日時</dt>
            <dd>{metricValue(metrics, "translation_last_translated_at")}</dd>
          </div>
        </dl>
      </section>
      <section className={adminStyles.serviceDetail} aria-labelledby="affection-data-status-title">
        <h4 id="affection-data-status-title">親愛度データ</h4>
        <dl className={`${adminStyles.readinessGrid} ${adminStyles.affectionReadiness}`}>
          <div data-ready={rankingReadyValue === true || undefined}>
            <dt>ランキング公開</dt>
            <dd>
              <strong>
                {rankingReadyValue === true
                  ? "公開中"
                  : rankingReadyValue === false
                    ? "未準備"
                    : "未取得"}
              </strong>
            </dd>
          </div>
          <div data-ready={rankingFreshValue === true || undefined}>
            <dt>集計鮮度</dt>
            <dd>
              <strong>
                {rankingFreshValue === true
                  ? "最新"
                  : rankingFreshValue === false
                    ? "要確認"
                    : "未取得"}
              </strong>
            </dd>
          </div>
          <div data-ready={typeof profileCount === "number" || undefined}>
            <dt>プロフィール</dt>
            <dd>
              <strong>{metricValue(metrics, "affection_profile_count")}</strong>
              {typeof profileCount === "number" && <span> 人</span>}
            </dd>
          </div>
          <div data-ready={seedCompleteValue === true || undefined}>
            <dt>既存議論の初期化</dt>
            <dd>
              <strong>
                {seedCompleteValue === true
                  ? "完了"
                  : seedCompleteValue === false
                    ? "未完了"
                    : "未取得"}
              </strong>
            </dd>
          </div>
        </dl>
        <dl className={adminStyles.inlineFacts}>
          <div>
            <dt>最終ランキング集計</dt>
            <dd>{metricValue(metrics, "affection_ranking_generated_at")}</dd>
          </div>
          <div>
            <dt>ランキングページ</dt>
            <dd>{metricValue(metrics, "affection_page_count")}</dd>
          </div>
          <div>
            <dt>初期化対象の議論</dt>
            <dd>{metricValue(metrics, "affection_seed_archive_count")}</dd>
          </div>
        </dl>
      </section>
      <dl className={adminStyles.inlineFacts}>
        <div>
          <dt>議論テーブルのストリーム</dt>
          <dd>{metricValue(metrics, "debate_stream_enabled")}</dd>
        </div>
        <div>
          <dt>ストリームの読取形式</dt>
          <dd>{metricValue(metrics, "debate_stream_view_type")}</dd>
        </div>
      </dl>
    </>
  );
}

/* oxlint-enable jsx-a11y/no-noninteractive-tabindex */
type MetricPeriod = "hour" | "day";

function MetricPeriodSelector({
  period,
  onChange,
}: {
  readonly period: MetricPeriod;
  readonly onChange: (period: MetricPeriod) => void;
}): React.JSX.Element {
  return (
    <fieldset className={adminStyles.periodSelector}>
      <legend>集計期間</legend>
      <button type="button" aria-pressed={period === "hour"} onClick={() => onChange("hour")}>
        直近1時間
      </button>
      <button type="button" aria-pressed={period === "day"} onClick={() => onChange("day")}>
        直近24時間
      </button>
    </fieldset>
  );
}

function RequestSummary({
  resources,
  metrics,
  period,
  counts,
}: {
  readonly resources: readonly { readonly key: string }[];
  readonly metrics: ReadonlyMap<string, AdminStatusMetric>;
  readonly period: MetricPeriod;
  readonly counts: readonly {
    readonly key: string;
    readonly label: string;
    readonly alert?: boolean;
  }[];
}): React.JSX.Element {
  return (
    <dl className={adminStyles.requestSummary}>
      {counts.map((count) => {
        const values = resources.map(
          (resource) => metrics.get(`${resource.key}_${period}_${count.key}`)?.value,
        );
        const total = values.every((value) => typeof value === "number")
          ? values.reduce<number>((sum, value) => sum + Number(value), 0)
          : null;
        return (
          <div
            key={count.key}
            data-alert={(count.alert && total !== null && total > 0) || undefined}
          >
            <dt>{count.label}</dt>
            <dd>{total === null ? "未取得" : total.toLocaleString("ja-JP")}</dd>
          </div>
        );
      })}
    </dl>
  );
}

function LambdaMetrics({
  metrics: source,
}: {
  readonly metrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup(source);
  const [period, setPeriod] = useState<MetricPeriod>("hour");
  return (
    <>
      <MetricPeriodSelector period={period} onChange={setPeriod} />
      <RequestSummary
        resources={LAMBDA_RESOURCES}
        metrics={metrics}
        period={period}
        counts={[
          { key: "invocations", label: "呼出合計" },
          { key: "errors", label: "エラー", alert: true },
          { key: "throttles", label: "抑制", alert: true },
        ]}
      />
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A horizontally scrollable data table needs keyboard focus. */}
      <section className={adminStyles.tableScroller} aria-label="Lambda関数状態" tabIndex={0}>
        <table className={`${adminStyles.resourceTable} ${adminStyles.periodTable}`}>
          <caption>{period === "hour" ? "直近1時間" : "直近24時間"}のLambda指標</caption>
          <thead>
            <tr>
              <th scope="col">処理</th>
              <th scope="col">呼出</th>
              <th scope="col">エラー</th>
              <th scope="col">抑制</th>
              <th scope="col">p95最大</th>
            </tr>
          </thead>
          <tbody>
            {LAMBDA_RESOURCES.map((resource) => (
              <tr key={resource.key}>
                <th scope="row">
                  {resource.label}
                  <small className={adminStyles.resourceSubtext}>
                    {metricValue(metrics, `${resource.key}_state`)} · 更新{" "}
                    {metricValue(metrics, `${resource.key}_update`)}
                  </small>
                </th>
                <td>{metricValue(metrics, `${resource.key}_${period}_invocations`)}</td>
                <td
                  data-alert={
                    Number(metrics.get(`${resource.key}_${period}_errors`)?.value) > 0 || undefined
                  }
                >
                  {metricValue(metrics, `${resource.key}_${period}_errors`)}
                </td>
                <td
                  data-alert={
                    Number(metrics.get(`${resource.key}_${period}_throttles`)?.value) > 0 ||
                    undefined
                  }
                >
                  {metricValue(metrics, `${resource.key}_${period}_throttles`)}
                </td>
                <td>{metricValue(metrics, `${resource.key}_${period}_duration`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className={adminStyles.metricNote}>
        状態は取得時点、件数は選択期間の合計です。p95最大は時間ごとのp95処理時間の最大値で、期間全体のp95ではありません。未実行時の時間は未取得です。
      </p>
    </>
  );
}

/* oxlint-disable jsx-a11y/no-noninteractive-tabindex -- Horizontally scrollable data tables need keyboard focus. */
function ApiGatewayMetrics({
  metrics: source,
}: {
  readonly metrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup(source);
  const [period, setPeriod] = useState<MetricPeriod>("hour");
  return (
    <>
      <MetricPeriodSelector period={period} onChange={setPeriod} />
      <RequestSummary
        resources={API_RESOURCES}
        metrics={metrics}
        period={period}
        counts={[
          { key: "requests", label: "リクエスト合計" },
          { key: "4xx", label: "4xx", alert: true },
          { key: "5xx", label: "5xx", alert: true },
        ]}
      />
      <section className={adminStyles.tableScroller} aria-label="API Gateway状態" tabIndex={0}>
        <table className={`${adminStyles.resourceTable} ${adminStyles.periodTable}`}>
          <caption>{period === "hour" ? "直近1時間" : "直近24時間"}のAPI指標</caption>
          <thead>
            <tr>
              <th scope="col">API</th>
              <th scope="col">呼出</th>
              <th scope="col">4xx</th>
              <th scope="col">5xx</th>
              <th scope="col">p95応答最大</th>
              <th scope="col">p95連携最大</th>
            </tr>
          </thead>
          <tbody>
            {API_RESOURCES.map((resource) => (
              <tr key={resource.key}>
                <th scope="row">
                  {resource.label}
                  <small className={adminStyles.resourceSubtext}>
                    {metricValue(metrics, `${resource.key}_protocol`)} · 自動反映{" "}
                    {metricValue(metrics, `${resource.key}_auto_deploy`)}
                  </small>
                </th>
                <td>{metricValue(metrics, `${resource.key}_${period}_requests`)}</td>
                <td
                  data-alert={
                    Number(metrics.get(`${resource.key}_${period}_4xx`)?.value) > 0 || undefined
                  }
                >
                  {metricValue(metrics, `${resource.key}_${period}_4xx`)}
                </td>
                <td
                  data-alert={
                    Number(metrics.get(`${resource.key}_${period}_5xx`)?.value) > 0 || undefined
                  }
                >
                  {metricValue(metrics, `${resource.key}_${period}_5xx`)}
                </td>
                <td>{metricValue(metrics, `${resource.key}_${period}_latency`)}</td>
                <td>{metricValue(metrics, `${resource.key}_${period}_integration_latency`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className={adminStyles.metricNote}>
        件数は選択期間の合計、p95最大は時間ごとのp95の最大値です。4xxは認証・入力エラー等、5xxはサーバー側エラーです。
      </p>
      {metrics.has("student_gacha_route_registered") && (
        <dl className={adminStyles.inlineFacts}>
          <div>
            <dt>生徒ガチャのDiscord受付ルート</dt>
            <dd>{metricValue(metrics, "student_gacha_route_registered")}</dd>
          </div>
        </dl>
      )}
    </>
  );
}

function EventBridgeMetrics({
  metrics: source,
}: {
  readonly metrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup(source);
  return (
    <>
      <section
        className={adminStyles.tableScroller}
        aria-label="定期実行とイベント配信"
        tabIndex={0}
      >
        <table className={`${adminStyles.resourceTable} ${adminStyles.wideTable}`}>
          <thead>
            <tr>
              <th scope="col">処理</th>
              <th scope="col">状態</th>
              <th scope="col">実行条件</th>
              <th scope="col">24時間の実行</th>
              <th scope="col">24時間の失敗</th>
            </tr>
          </thead>
          <tbody>
            {EVENT_RESOURCES.map((resource) => (
              <tr key={resource.key}>
                <th scope="row">{resource.label}</th>
                <td>{metricValue(metrics, `${resource.key}_state`)}</td>
                <td>{metricValue(metrics, `${resource.key}_expression`)}</td>
                <td>
                  {resource.hasDeliveryMetrics
                    ? metricValue(metrics, `${resource.key}_day_invocations`)
                    : "対象外"}
                </td>
                <td>
                  {resource.hasDeliveryMetrics
                    ? metricValue(metrics, `${resource.key}_day_failures`)
                    : "対象外"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <dl className={adminStyles.inlineFacts}>
        <div>
          <dt>Runtime調整の最大再試行</dt>
          <dd>{metricValue(metrics, "runtime_retry_attempts")}回</dd>
        </div>
      </dl>
    </>
  );
}

function CloudFormationMetrics({
  metrics: source,
}: {
  readonly metrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup(source);
  return (
    <section
      className={adminStyles.tableScroller}
      aria-label="CloudFormation Stack状態"
      tabIndex={0}
    >
      <table className={`${adminStyles.resourceTable} ${adminStyles.wideTable}`}>
        <thead>
          <tr>
            <th scope="col">管理領域</th>
            <th scope="col">Stack状態</th>
            <th scope="col">差分</th>
            <th scope="col">削除保護</th>
            <th scope="col">最終更新</th>
          </tr>
        </thead>
        <tbody>
          {STACK_RESOURCES.map((resource) => (
            <tr key={resource.key}>
              <th scope="row">{resource.label}</th>
              <td>{metricValue(metrics, `${resource.key}_status`)}</td>
              <td>{metricValue(metrics, `${resource.key}_drift`)}</td>
              <td>{metricValue(metrics, `${resource.key}_termination_protection`)}</td>
              <td>{metricValue(metrics, `${resource.key}_updated_at`)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function SsmMetrics({
  metrics: source,
}: {
  readonly metrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup(source);
  return (
    <>
      <dl className={adminStyles.readinessGrid}>
        {CONFIGURATION_GROUPS.map((group) => {
          const ready = metricValue(metrics, `${group.key}_ready`);
          const required = metricValue(metrics, `${group.key}_required`);
          return (
            <div key={group.key}>
              <dt>{group.label}</dt>
              <dd>
                <strong>{ready}</strong>
                <span>／ {required} 項目</span>
              </dd>
            </div>
          );
        })}
      </dl>
      <dl className={adminStyles.inlineFacts}>
        <div>
          <dt>Runtime prompt切替</dt>
          <dd>{metricValue(metrics, "runtime_prompt_pointer_present")}</dd>
        </div>
        <div>
          <dt>設定の最終更新</dt>
          <dd>{metricValue(metrics, "latest_modified_at")}</dd>
        </div>
        {metrics.has("student_gacha_enabled") && (
          <div>
            <dt>生徒ガチャの受付設定</dt>
            <dd>{metricValue(metrics, "student_gacha_enabled")}</dd>
          </div>
        )}
        {metrics.has("student_gacha_verification_key_present") && (
          <div>
            <dt>生徒ガチャのDiscord署名検証キー</dt>
            <dd>{metricValue(metrics, "student_gacha_verification_key_present")}</dd>
          </div>
        )}
      </dl>
    </>
  );
}

function CostGovernanceMetrics({
  metrics: source,
}: {
  readonly metrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup(source);
  return (
    <>
      <section className={adminStyles.tableScroller} aria-label="予算状態" tabIndex={0}>
        <table className={adminStyles.resourceTable}>
          <thead>
            <tr>
              <th scope="col">予算</th>
              <th scope="col">実績使用率</th>
              <th scope="col">予測使用率</th>
              <th scope="col">状態</th>
            </tr>
          </thead>
          <tbody>
            {[
              { key: "project", label: "シッテムの箱" },
              { key: "account", label: "AWSアカウント" },
            ].map((budget) => (
              <tr key={budget.key}>
                <th scope="row">{budget.label}</th>
                <td>{metricValue(metrics, `${budget.key}_actual_percent`)}</td>
                <td>{metricValue(metrics, `${budget.key}_forecast_percent`)}</td>
                <td>{metricValue(metrics, `${budget.key}_health`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <dl className={adminStyles.inlineFacts}>
        <div>
          <dt>費用異常通知</dt>
          <dd>{metricValue(metrics, "anomaly_subscription")}</dd>
        </div>
        <div>
          <dt>通知頻度</dt>
          <dd>{metricValue(metrics, "anomaly_frequency")}</dd>
        </div>
        <div>
          <dt>確認済み通知先</dt>
          <dd>
            {metricValue(metrics, "anomaly_confirmed_subscribers")}／
            {metricValue(metrics, "anomaly_subscribers")}
          </dd>
        </div>
      </dl>
    </>
  );
}

function ExternalMetrics({
  metrics: source,
}: {
  readonly metrics: readonly AdminStatusMetric[];
}): React.JSX.Element {
  const metrics = metricLookup(source);
  return (
    <section className={adminStyles.tableScroller} aria-label="外部集計状態" tabIndex={0}>
      <table className={`${adminStyles.resourceTable} ${adminStyles.wideTable}`}>
        <thead>
          <tr>
            <th scope="col">取得元</th>
            <th scope="col">初期取込</th>
            <th scope="col">鮮度</th>
            <th scope="col">最終成功</th>
            <th scope="col">最終失敗</th>
            <th scope="col">失敗区分</th>
          </tr>
        </thead>
        <tbody>
          {EXTERNAL_SOURCES.map((source) => (
            <tr key={source.key}>
              <th scope="row">{source.label}</th>
              <td>{metricValue(metrics, `${source.key}_initial_complete`)}</td>
              <td>{metricValue(metrics, `${source.key}_fresh`)}</td>
              <td>{metricValue(metrics, `${source.key}_last_success_at`)}</td>
              <td>{metricValue(metrics, `${source.key}_last_failure_at`)}</td>
              <td>{metricValue(metrics, `${source.key}_failure_code`)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
/* oxlint-enable jsx-a11y/no-noninteractive-tabindex */

function ServiceMetrics({
  section,
  translationMetrics,
  nextTaskImageTags,
}: {
  readonly section: AdminStatusSection;
  readonly translationMetrics: readonly AdminStatusMetric[];
  readonly nextTaskImageTags: readonly string[];
}): React.JSX.Element {
  if (section.service === "ecs") return <EcsMetrics section={section} />;
  if (section.service === "ecr") {
    return <EcrMetrics section={section} nextTaskImageTags={nextTaskImageTags} />;
  }
  if (section.service === "inspector") return <InspectorMetrics section={section} />;
  if (section.service === "s3") return <S3Metrics metrics={section.metrics} />;
  if (section.service === "dynamodb") {
    return <DynamoDbMetrics metrics={section.metrics} translationMetrics={translationMetrics} />;
  }
  if (section.service === "lambda") return <LambdaMetrics metrics={section.metrics} />;
  if (section.service === "sqs") return <SqsMetrics metrics={section.metrics} />;
  if (section.service === "apigateway") return <ApiGatewayMetrics metrics={section.metrics} />;
  if (section.service === "eventbridge") return <EventBridgeMetrics metrics={section.metrics} />;
  if (section.service === "cloudformation") {
    return <CloudFormationMetrics metrics={section.metrics} />;
  }
  if (section.service === "ssm") return <SsmMetrics metrics={section.metrics} />;
  if (section.service === "cost_governance") {
    return <CostGovernanceMetrics metrics={section.metrics} />;
  }
  if (section.service === "signer") return <SignerMetrics metrics={section.metrics} />;
  if (section.service === "external") return <ExternalMetrics metrics={section.metrics} />;
  return <SimpleMetricGrid section={section} />;
}

function ServiceCard({
  section,
  translationMetrics,
  nextTaskImageTags,
}: {
  readonly section: AdminStatusSection;
  readonly translationMetrics: readonly AdminStatusMetric[];
  readonly nextTaskImageTags: readonly string[];
}): React.JSX.Element {
  const presentation = SERVICE_PRESENTATION[section.service];
  const wide =
    section.service === "ecs" ||
    section.service === "ecr" ||
    section.service === "inspector" ||
    section.service === "s3" ||
    section.service === "dynamodb" ||
    section.service === "lambda" ||
    section.service === "sqs" ||
    section.service === "apigateway" ||
    section.service === "eventbridge" ||
    section.service === "cloudformation" ||
    section.service === "ssm" ||
    section.service === "cost_governance" ||
    section.service === "external";
  const summary =
    section.service === "ecs" && section.summary === "IDLE"
      ? "Scale-to-Zeroで待機しています。"
      : section.summary;
  return (
    <article
      className={adminStyles.statusCard}
      id={`admin-service-${section.service}`}
      data-layout={wide ? "wide" : "standard"}
      data-service={section.service}
    >
      <header className={adminStyles.statusCardHeader}>
        <div className={adminStyles.serviceIdentity}>
          <span className={adminStyles.serviceIcon} data-service={section.service}>
            <ServiceIcon service={section.service} />
          </span>
          <div>
            <h3>
              {presentation.name.split(/(\d+)/u).map((part, index) =>
                /^\d+$/u.test(part) ? (
                  <span
                    className={
                      section.service === "s3"
                        ? adminStyles.displayNumericGlyph
                        : adminStyles.numericGlyph
                    }
                    key={`${part}-${index}`}
                  >
                    {part}
                  </span>
                ) : (
                  part
                ),
              )}
            </h3>
            <span>{presentation.purpose}</span>
          </div>
        </div>
        <StateBadge state={section.state} />
      </header>
      <p className={`${adminStyles.serviceSummary} ${commonStyles.japaneseText}`}>{summary}</p>
      <ServiceMetrics
        section={section}
        translationMetrics={translationMetrics}
        nextTaskImageTags={nextTaskImageTags}
      />
    </article>
  );
}

function AwsStatusPanel({
  status,
}: {
  readonly status: UseQueryResult<AdminStatusResponse>;
}): React.JSX.Element {
  const data = status.data;
  const translationMetrics =
    data?.sections
      .find((section) => section.service === "inspector")
      ?.metrics.filter((metric) => TRANSLATION_CACHE_METRIC_NAMES.has(metric.name)) ?? [];
  const ecsDetails = data?.sections.find((section) => section.service === "ecs")?.details;
  const nextTaskImageTags = ecsDetails?.kind === "ecs" ? ecsDetails.nextTaskImageTags : [];
  const orderedSections =
    data === undefined
      ? []
      : [...data.sections].sort(
          (left, right) =>
            (SERVICE_ORDER_INDEX.get(left.service) ?? Number.MAX_SAFE_INTEGER) -
            (SERVICE_ORDER_INDEX.get(right.service) ?? Number.MAX_SAFE_INTEGER),
        );

  return (
    <section
      className={adminStyles.adminPanel}
      id="admin-status"
      aria-labelledby="status-title"
      data-route-motion-terminal=""
    >
      <header className={adminStyles.panelHeader}>
        <div>
          <p className={adminStyles.panelEyebrow} lang="en">
            AWS STATUS
          </p>
          <h2 id="status-title">サービス状態</h2>
        </div>
      </header>
      {status.isPending && !data && <StatusLoadingState />}
      {status.isError && !data && (
        <PanelState
          title="AWSの状態を読み込めませんでした"
          message={errorMessage(status.error, "通信状態を確認してください。")}
          onRetry={() => void status.refetch()}
        />
      )}
      {data && (
        <div className={adminStyles.statusGrid}>
          {orderedSections.map((section) => (
            <ServiceCard
              key={section.service}
              section={section}
              translationMetrics={translationMetrics}
              nextTaskImageTags={nextTaskImageTags}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function AuthorizedAdminPage({ csrfToken }: { readonly csrfToken: string }): React.JSX.Element {
  const status = useQuery({
    queryKey: ["admin", "status"],
    queryFn: ({ signal }) => getAdminStatus(signal),
  });
  useAuthenticationRecovery(status.error);
  const [currentSection, setCurrentSection] = useState("admin-overview");

  useEffect(() => {
    let frame: number | null = null;
    function updateCurrentSection(): void {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const navigation = document.querySelector<HTMLElement>("[data-admin-navigation]");
        const readingEdge =
          window.innerWidth < 1024 ? (navigation?.getBoundingClientRect().bottom ?? 0) + 20 : 100;
        const sections = document.querySelectorAll<HTMLElement>(
          "#admin-overview, #admin-status, [id^='admin-service-']",
        );
        let selected = "admin-overview";
        for (const section of sections) {
          if (section.getBoundingClientRect().top > readingEdge) break;
          selected = section.id;
        }
        setCurrentSection(selected);
      });
    }
    window.addEventListener("scroll", updateCurrentSection, { passive: true });
    window.addEventListener("resize", updateCurrentSection);
    return () => {
      window.removeEventListener("scroll", updateCurrentSection);
      window.removeEventListener("resize", updateCurrentSection);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, []);

  const serviceStates = new Map(
    status.data?.sections.map((section) => [section.service, section.state] as const) ?? [],
  );

  return (
    <div className={adminStyles.adminPage} data-route-motion-ready="">
      <header className={`${commonStyles.pageHeader} ${routeStyles.routeMotionItem}`}>
        <p className={commonStyles.eyebrow} lang="en">
          SERVICE STATUS
        </p>
        <h1
          className={`${commonStyles.japaneseText} ${commonStyles.japaneseHeading}`}
          tabIndex={-1}
        >
          サービス状態確認
        </h1>
      </header>
      <div className={adminStyles.adminWorkspace}>
        <nav
          className={adminStyles.sectionNavigation}
          aria-label="管理画面内ナビゲーション"
          data-admin-navigation=""
        >
          <a
            className={adminStyles.sectionPrimaryLink}
            href="#admin-overview"
            aria-current={currentSection === "admin-overview" ? "location" : undefined}
            onClick={() => setCurrentSection("admin-overview")}
          >
            概要
          </a>
          <a
            className={adminStyles.sectionPrimaryLink}
            href="#admin-status"
            aria-current={currentSection === "admin-status" ? "location" : undefined}
            onClick={() => setCurrentSection("admin-status")}
          >
            サービス
          </a>
          <div className={adminStyles.serviceAnchorList}>
            {SERVICE_ORDER.map((service) => {
              const state = serviceStates.get(service);
              const attentionState = state === "warning" || state === "critical" ? state : null;
              const serviceName = SERVICE_PRESENTATION[service].name;
              return (
                <a
                  aria-label={
                    attentionState === null
                      ? undefined
                      : `${serviceName}（${HEALTH_LABELS[attentionState]}）`
                  }
                  aria-current={
                    currentSection === `admin-service-${service}` ? "location" : undefined
                  }
                  onClick={() => setCurrentSection(`admin-service-${service}`)}
                  data-state={attentionState ?? undefined}
                  href={`#admin-service-${service}`}
                  key={service}
                >
                  <span className={adminStyles.serviceAnchorMarker} aria-hidden="true" />
                  {serviceName}
                  {attentionState !== null && (
                    <span
                      className={adminStyles.serviceAnchorAlert}
                      data-state={attentionState}
                      aria-hidden="true"
                    >
                      <svg viewBox="0 0 20 20" focusable="false">
                        <path d="M10 2.5 18 17H2L10 2.5Z" />
                        <path d="M10 7v4.5M10 14.5v.1" />
                      </svg>
                    </span>
                  )}
                </a>
              );
            })}
          </div>
        </nav>
        <div className={adminStyles.adminContent}>
          <OverviewPanel csrfToken={csrfToken} status={status} />
          <AwsStatusPanel status={status} />
        </div>
      </div>
    </div>
  );
}

export default function AdminPage({ csrfToken }: AdminPageProps): React.JSX.Element {
  return <AuthorizedAdminPage csrfToken={csrfToken} />;
}
