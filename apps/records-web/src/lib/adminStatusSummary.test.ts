// @vitest-environment node

import { describe, expect, it } from "vite-plus/test";

import { serviceSummary } from "./adminStatusSummary";

describe("serviceSummary", () => {
  it("explains normal ECS standby and localizes DynamoDB throttling", () => {
    expect(serviceSummary({ service: "ecs", state: "healthy", summary: "IDLE", metrics: [] })).toBe(
      "Scale-to-Zeroで待機しています。",
    );
    expect(
      serviceSummary({
        service: "dynamodb",
        state: "warning",
        summary: "直近1時間にDynamoDB throttleを検出しました。",
        metrics: [],
      }),
    ).toBe("直近1時間にDynamoDBのスロットリングを検出しました。");
  });

  it("lists only reported positive Inspector counts in severity order", () => {
    expect(
      serviceSummary({
        service: "inspector",
        state: "critical",
        summary: "検出結果を確認しました。",
        metrics: [
          { name: "active_high", value: 2 },
          { name: "active_critical", value: 1 },
          { name: "active_medium", value: 0 },
          { name: "active_low", value: null },
        ],
      }),
    ).toBe("脆弱性の検出（重大1件、高2件）");
  });

  it("distinguishes missing coverage from zero and keeps findings alongside partial coverage", () => {
    const section = {
      service: "inspector",
      state: "warning",
      summary: "検出結果を確認しました。",
    } as const;
    expect(serviceSummary({ ...section, metrics: [{ name: "coverage_count", value: 0 }] })).toBe(
      "検査対象のイメージがありません。",
    );
    const metrics = [
      { name: "active_high", value: 3 },
      { name: "coverage_count", value: 2 },
    ];
    expect(
      serviceSummary({ ...section, metrics: [...metrics, { name: "coverage_active", value: 1 }] }),
    ).toBe("脆弱性の検出（高3件）。2件中1件で検査が有効です。");
    expect(
      serviceSummary({
        ...section,
        metrics: [...metrics, { name: "coverage_active", value: null }],
      }),
    ).toBe("脆弱性の検出（高3件）");
  });

  it.each([
    ["web_public_access_blocked", false, "Webサイトの公開ブロック設定を確認してください。"],
    ["media_encrypted", false, "画像の暗号化設定を確認してください。"],
    ["release_versioning", "Suspended", "リリース成果物のバージョン管理設定を確認してください。"],
    [
      "memorial_upload_versioning",
      "Enabled",
      "メモリアル原本のバージョン管理設定を確認してください。",
    ],
    ["memorial_upload_abort_days", 0, "メモリアル原本の自動削除設定を確認してください。"],
  ] as const)("identifies the S3 protection warning for %s", (name, value, reason) => {
    expect(
      serviceSummary({
        service: "s3",
        state: "warning",
        summary: "Bucket保護設定と日次の容量を確認しました。",
        metrics: [{ name, value }],
      }),
    ).toBe(reason);
  });

  it("keeps the missing asset reason with partial S3 metrics", () => {
    const summary = "生徒ガチャに必要な素材の一部がありません。";
    expect(
      serviceSummary({
        service: "s3",
        state: "warning",
        summary,
        metrics: [
          { name: "web_size_bytes", value: null },
          { name: "media_versioning", value: null },
          { name: "memorial_upload_versioning", value: "Disabled" },
          { name: "memorial_upload_expiration_days", value: null },
          { name: "student_gacha_roster_present", value: false },
        ],
      }),
    ).toBe(summary);
  });

  it("distinguishes actual costs from forecasts and preserves exact threshold boundaries", () => {
    const section = {
      service: "cost_governance",
      state: "warning",
      summary: "予算使用率とCost Anomaly通知を確認しました。",
    } as const;
    const metrics = [
      { name: "project_actual_percent", value: "80" },
      { name: "account_forecast_percent", value: "99.999999999999999" },
    ];
    expect(serviceSummary({ ...section, metrics })).toBe(
      "シッテムの箱の予算使用率が80%に達しました。",
    );
    const forecast = { name: "account_forecast_percent", value: "100.2" };
    expect(serviceSummary({ ...section, metrics: [forecast] })).toBe(
      "AWSアカウントの予算使用率が100%に達する見込みです。",
    );
    expect(
      serviceSummary({
        ...section,
        state: "critical",
        metrics: [forecast, { name: "project_actual_percent", value: "100" }],
      }),
    ).toBe("シッテムの箱の予算使用率が100%に達しました。");
  });

  it("does not treat missing anomaly subscription data as zero", () => {
    const section = {
      service: "cost_governance",
      state: "warning",
      summary: "予算使用率とCost Anomaly通知を確認しました。",
    } as const;
    const metrics = [
      { name: "project_forecast_percent", value: null },
      { name: "anomaly_subscribers", value: 2 },
    ];
    expect(serviceSummary({ ...section, metrics })).toBe(
      "予算の使用率と費用異常の通知設定を確認してください。",
    );
    expect(
      serviceSummary({
        ...section,
        metrics: [...metrics, { name: "anomaly_confirmed_subscribers", value: 1 }],
      }),
    ).toContain("未確認");
    expect(
      serviceSummary({ ...section, metrics: [{ name: "anomaly_subscribers", value: 0 }] }),
    ).toBe("費用異常の通知先が未登録です。");
  });

  it("totals daily errors by resource without double counting hourly metrics or partial sums", () => {
    const section = {
      service: "lambda",
      state: "warning",
      summary: "関数の状態を確認しました。",
      metrics: [
        { name: "records_auth_hour_errors", value: 1 },
        { name: "records_auth_day_errors", value: 3 },
        { name: "records_read_day_errors", value: 2 },
        { name: "records_read_day_throttles", value: 1 },
      ],
    } as const;
    expect(serviceSummary(section)).toBe("直近24時間にエラー5件、実行の抑制1件が発生しました。");
    expect(serviceSummary({ ...section, state: "unknown" })).toBe(section.summary);
    expect(
      serviceSummary({
        ...section,
        metrics: [...section.metrics, { name: "records_auth_day_throttles", value: null }],
      }),
    ).toBe("直近24時間にエラー5件が発生しました。");
  });

  it("reports API 5xx errors and preserves a specific route warning", () => {
    const section = {
      service: "apigateway",
      state: "warning",
      summary: "HTTP APIを確認しました。",
      metrics: [
        { name: "records_day_4xx", value: 12 },
        { name: "records_day_5xx", value: 2 },
      ],
    } as const;
    expect(serviceSummary(section)).toBe("直近24時間に5xxエラー2件が発生しました。");
    const summary = "生徒ガチャの受付ルートを確認してください。";
    expect(
      serviceSummary({
        ...section,
        summary,
        metrics: [...section.metrics, { name: "student_gacha_route_registered", value: false }],
      }),
    ).toBe(summary);
  });
});
