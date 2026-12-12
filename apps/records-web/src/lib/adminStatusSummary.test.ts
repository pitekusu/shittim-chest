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
