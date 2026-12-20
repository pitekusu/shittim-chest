import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { AdminStatusResponse } from "../api/types";
import { response } from "../test/recordsTestUtils";
import AdminPage from "./AdminPage";
import AdminPromptsPage from "./AdminPromptsPage";

const statusResponse: AdminStatusResponse = {
  schemaVersion: 1,
  generatedAt: "2026-08-24T03:00:00Z",
  expiresAt: "2026-08-24T03:01:00Z",
  stale: false,
  overall: {
    state: "warning",
    criticalAlarms: 0,
    warningAlarms: 1,
    partial: true,
    activeAlarms: [{ code: "dynamo-db-throttle", severity: "warning", service: "dynamodb" }],
  },
  sections: [
    {
      service: "ecs",
      state: "healthy",
      summary: "Scale-to-Zeroで待機しています。",
      metrics: [
        { name: "desired_count", value: 0 },
        { name: "running_count", value: 0 },
      ],
    },
    {
      service: "dynamodb",
      state: "healthy",
      summary: "Table状態と保護設定を確認しました。",
      metrics: [{ name: "affection_ranking_fresh", value: true }],
    },
    {
      service: "inspector",
      state: "unknown",
      summary: "状態を取得できません。",
      metrics: [],
    },
  ],
};

function renderAdmin(isAdmin = true, view: "status" | "prompts" = "status") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/admin"]}>
        {view === "prompts" ? (
          <AdminPromptsPage isAdmin={isAdmin} csrfToken="csrf-token" />
        ) : (
          <AdminPage csrfToken="csrf-token" />
        )}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AdminPage", () => {
  it("compares queues, flags DLQ backlog and keeps missing metrics distinct from zero", async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        response({
          ...statusResponse,
          sections: [
            {
              service: "sqs",
              state: "warning",
              summary: "DLQを確認してください。",
              metrics: [
                { name: "memorial_queued_messages", value: 3 },
                { name: "memorial_inflight_messages", value: 1 },
                { name: "memorial_delayed_messages", value: 0 },
                { name: "memorial_oldest_message_age_seconds", value: "45.000" },
                { name: "visible_messages", value: 0 },
                { name: "inflight_messages", value: 0 },
                { name: "delayed_messages", value: 1 },
                { name: "momotalk_dlq_visible_messages", value: 2 },
                { name: "momotalk_dlq_oldest_message_age_seconds", value: null },
                { name: "momotalk_dlq_encrypted", value: false },
                { name: "momotalk_dlq_retention_seconds", value: 1209600 },
                { name: "mobile_push_visible_messages", value: 1 },
                { name: "mobile_push_oldest_message_age_seconds", value: "12.000" },
                { name: "mobile_push_dlq_visible_messages", value: 0 },
                { name: "illustration_dlq_visible_messages", value: 1 },
              ],
            },
          ],
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderAdmin(false);
    fireEvent.click(await screen.findByRole("button", { name: /^SQS/ }));
    expect(screen.getByRole("button", { name: /^SQS/ })).toHaveTextContent(
      "記録・親愛度投影、勝者イラスト、モモトークの失敗キューに残件があります。",
    );
    const queues = within(await screen.findByRole("region", { name: "SQSキュー一覧" }));
    expect(queues.getByRole("row", { name: /^勝者イラスト\s*失敗キュー/ })).toHaveAttribute(
      "data-alert",
      "true",
    );
    expect(queues.getByRole("row", { name: /^Android通知\s*通知キュー/ })).toHaveAttribute(
      "data-alert",
      "false",
    );
    const generation = queues.getByRole("row", { name: /^メモリアル\s*生成キュー/ });
    expect(generation).toHaveAttribute("data-alert", "false");
    expect(
      within(generation)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["3", "1", "0", "45秒"]);
    expect(queues.getByRole("row", { name: /^記録・親愛度投影/ })).toHaveAttribute(
      "data-alert",
      "true",
    );
    const failure = queues.getByRole("row", { name: /^モモトーク\s*失敗キュー/ });
    expect(failure).toHaveAttribute("data-alert", "true");
    expect(
      within(failure)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["2", "未取得", "未取得", "未取得"]);
    expect(screen.getByRole("region", { name: "SQS保護設定" })).not.toBeVisible();
    fireEvent.click(screen.getByText("暗号化・保存期間を確認"));
    const settings = within(screen.getByRole("region", { name: "SQS保護設定" }));
    const setting = settings.getByRole("row", { name: /^モモトーク\s*失敗キュー/ });
    expect(setting).toHaveTextContent("無効14日");
    expect(within(setting).getByText("無効")).toHaveAttribute("data-alert", "true");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("switches metric periods independently without fetching another snapshot", async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        response({
          ...statusResponse,
          sections: [
            {
              service: "lambda",
              state: "healthy",
              summary: "Lambda確認済み",
              metrics: [
                { name: "records_auth_hour_invocations", value: 3 },
                { name: "records_auth_day_invocations", value: 123 },
                { name: "records_auth_day_errors", value: 2 },
                { name: "records_auth_day_duration", value: "45.000" },
              ],
            },
            {
              service: "apigateway",
              state: "healthy",
              summary: "API確認済み",
              metrics: [
                { name: "records_hour_requests", value: 7 },
                { name: "records_day_requests", value: 456 },
              ],
            },
          ],
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderAdmin(false);
    fireEvent.click(await screen.findByRole("button", { name: /^Lambda/ }));
    fireEvent.click(screen.getByRole("button", { name: /^API Gateway/ }));
    const hourLambda = await screen.findByRole("table", { name: "直近1時間のLambda指標" });
    const lambda = within(hourLambda.closest("article")!);
    const api = within(
      screen.getByRole("table", { name: "直近1時間のAPI指標" }).closest("article")!,
    );
    expect(within(hourLambda).getByRole("row", { name: /^認証API/ })).toHaveTextContent("3");
    fireEvent.click(lambda.getByRole("radio", { name: "直近24時間" }));
    expect(lambda.getByRole("radio", { name: "直近24時間" })).toBeChecked();
    const totals = lambda.getByRole("row", { name: /^合計/ });
    expect(within(totals).getAllByText("未取得")).toHaveLength(3);
    expect(within(totals).getByText("合計対象外")).toBeInTheDocument();
    const dayRow = lambda.getByRole("row", { name: /^認証API/ });
    expect(dayRow).toHaveTextContent("123");
    expect(dayRow).toHaveTextContent("45 ms");
    expect(within(dayRow).getByText("2")).toHaveAttribute("data-alert", "true");
    expect(api.getByRole("table", { name: "直近1時間のAPI指標" })).toBeVisible();
    fireEvent.click(api.getByRole("radio", { name: "直近24時間" }));
    expect(api.getByRole("table", { name: "直近24時間のAPI指標" })).toHaveTextContent("456");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows storage capacity without hiding zero or inventing missing capacity", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          response({
            ...statusResponse,
            sections: [
              {
                service: "s3",
                state: "healthy",
                summary: "S3確認済み",
                metrics: [
                  { name: "web_size_bytes", value: 0 },
                  { name: "media_size_bytes", value: 1048576 },
                  { name: "release_size_bytes", value: null },
                ],
              },
            ],
          }),
        ),
      ),
    );
    renderAdmin();
    fireEvent.click(await screen.findByRole("button", { name: /^S3/ }));
    expect(await screen.findByText("1 MiB", { exact: true })).toBeVisible();
    expect(screen.getByText("0 B", { exact: true })).toBeVisible();
    const disclosure = screen.getByText("保護設定・自動削除を確認").closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    fireEvent.click(screen.getByText("保護設定・自動削除を確認"));
    expect(disclosure).toHaveAttribute("open");
  });

  it("loads service status for a non-admin member", async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(response(statusResponse)));
    vi.stubGlobal("fetch", fetchMock);

    renderAdmin(false);

    expect(await screen.findByRole("heading", { name: "サービス状態確認" })).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: /^ECS/ }));
    expect(await screen.findByText("Scale-to-Zeroで待機しています。")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "ACCESS DENIED" })).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/api/v1/admin/status"]);
  });

  it("loads prompt management and its independent application-status snapshot", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    renderAdmin(true, "prompts");

    expect(screen.getByRole("heading", { name: "プロンプト管理" })).toBeVisible();
    expect(screen.getByRole("region", { name: "プロンプト編集" })).toBeVisible();
    expect(screen.getByRole("button", { name: "変更履歴を開く" })).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(
      expect.arrayContaining([
        "/api/v1/admin/prompts",
        "/api/v1/admin/prompts/revisions",
        "/api/v1/admin/status",
      ]),
    );
  });

  it("shows stale and partial notices together without hiding known states or alarm links", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(response({ ...statusResponse, stale: true }))),
    );
    renderAdmin();

    expect(await screen.findByRole("button", { name: /^Inspector/ })).toHaveTextContent("未確認");
    expect(screen.getByRole("button", { name: /^ECS/ })).toHaveTextContent("正常");
    expect(screen.getByRole("link", { name: /DynamoDBのスロットリング/ })).toHaveAttribute(
      "href",
      "/admin#admin-service-dynamodb",
    );
    expect(screen.getByText("状態を取得できません。")).toBeVisible();
    expect(screen.getByText(/Inspectorの情報を確認できませんでした/)).toBeVisible();
    expect(screen.getByText(/有効期限を過ぎています/)).toBeVisible();
  });

  it("preserves Inspector translation metrics when DynamoDB collection fails", async () => {
    const partial: AdminStatusResponse = {
      ...statusResponse,
      sections: [
        { service: "dynamodb", state: "unknown", summary: "状態を取得できません。", metrics: [] },
        {
          service: "inspector",
          state: "healthy",
          summary: "確認しました。",
          metrics: [{ name: "translation_cache_count", value: 42 }],
        },
      ],
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(partial)));
    renderAdmin();
    const dynamo = await screen.findByRole("button", { name: /^DynamoDB/ });
    expect(dynamo).toHaveTextContent("未確認");
    fireEvent.click(dynamo);
    expect(screen.getByRole("region", { name: "脆弱性概要翻訳キャッシュ" })).toHaveTextContent(
      "翻訳キャッシュ件数42",
    );
  });

  it("distinguishes pending drift checks from a missing CloudFormation response", async () => {
    const partial: AdminStatusResponse = {
      ...statusResponse,
      sections: [
        {
          service: "cloudformation",
          state: "unknown",
          summary: "ドリフト検査中のスタックがあります。",
          metrics: [
            { name: "runtime_status", value: "UPDATE_COMPLETE" },
            { name: "runtime_drift", value: "CHECK_IN_PROGRESS" },
            { name: "operations_drift", value: "DRIFTED" },
            { name: "records_application_drift", value: "NOT_CHECKED" },
          ],
        },
      ],
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(partial)));
    renderAdmin();
    expect(await screen.findByText("CloudFormationの一部が未確認です。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^CloudFormation/ }));
    const stacks = within(screen.getByRole("region", { name: "CloudFormation Stack状態" }));
    expect(stacks.getByRole("row", { name: /^討論Runtime/ })).toHaveTextContent("更新完了検査中");
    expect(stacks.getByRole("row", { name: /^運用監視/ })).toHaveTextContent("差分あり");
    expect(stacks.getByRole("row", { name: /^議事録Application/ })).toHaveTextContent("未検査");
    expect(screen.queryByText(/詳細データを取得できませんでした/)).not.toBeInTheDocument();
  });

  it("shows an explicit empty result and allows a manual refresh", async () => {
    const empty = {
      ...statusResponse,
      overall: { state: "unknown", criticalAlarms: 0, warningAlarms: 0, partial: true },
      sections: [],
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(empty))
      .mockResolvedValueOnce(response(statusResponse));
    vi.stubGlobal("fetch", fetchMock);
    renderAdmin();
    expect(await screen.findByText(/表示できるサービス情報がありません/)).toBeVisible();
    expect(screen.queryByText("全0サービス")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /^正常なサービス/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "状態を更新" }));
    const dynamo = await screen.findByRole("button", { name: /^DynamoDB/ });
    expect(dynamo).toHaveTextContent("正常");
    expect(dynamo).toHaveTextContent("関連アラームあり");
    fireEvent.click(dynamo);
    expect(screen.getByRole("article", { name: "DynamoDBの詳細" })).toHaveTextContent(
      "DynamoDBのスロットリング",
    );
    fireEvent.click(screen.getByRole("button", { name: /^Inspector/ }));
    expect(screen.getByText(/詳細データを取得できませんでした/)).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retains open details and previously collected data on a failed refresh", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(statusResponse))
      .mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    renderAdmin();
    const ecs = await screen.findByRole("button", { name: /^ECS/ });
    const inspector = screen.getByRole("button", { name: /^Inspector/ });
    expect(ecs).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(ecs);
    fireEvent.click(inspector);
    expect(screen.getByRole("article", { name: "Inspectorの詳細" })).toBeVisible();
    fireEvent.click(inspector);
    expect(inspector).toHaveAttribute("aria-expanded", "false");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "状態を更新" }));
    expect(await screen.findByText("状態を更新できませんでした")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("前回の取得結果を表示しています。");
    expect(ecs).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Scale-to-Zeroで待機しています。")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the refresh button focused and announces a single result on repeated activation", async () => {
    const pending = Promise.withResolvers<Response>();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(statusResponse))
      .mockReturnValue(pending.promise);
    vi.stubGlobal("fetch", fetchMock);
    renderAdmin();
    await screen.findByRole("region", { name: "システム全体" });
    const refresh = screen.getByRole("button", { name: "状態を更新" });
    refresh.focus();
    fireEvent.click(refresh);
    fireEvent.click(refresh);
    await waitFor(() => expect(refresh).toHaveAttribute("aria-disabled", "true"));
    expect(refresh).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("最新のAWS状態を確認しています。");
    fireEvent.click(refresh);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    pending.resolve(
      response({
        ...statusResponse,
        generatedAt: "2026-08-24T15:03:00Z",
        expiresAt: "2026-08-24T15:04:00Z",
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "更新が完了しました。00:03取得、システム全体は注意です。",
      ),
    );
    expect(screen.getByText("2026年8月25日")).toBeVisible();
    expect(refresh).toHaveFocus();
    expect(refresh).not.toHaveAttribute("aria-disabled");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("orders reasons by urgency without counting alarm causes as additional services", async () => {
    const snapshot: AdminStatusResponse = {
      ...statusResponse,
      overall: {
        ...statusResponse.overall,
        state: "critical",
        activeAlarms: [
          { code: "dynamo-db-throttle", severity: "warning", service: "dynamodb" },
          { code: "heartbeat-stale", severity: "critical", service: "ecs" },
          { code: "bot-not-ready", severity: "critical", service: "ecs" },
        ],
        criticalAlarms: 1,
      },
      sections: statusResponse.sections.map((section) =>
        section.service === "ecs"
          ? { ...section, state: "critical", summary: "稼働確認信号が途絶えています。" }
          : section,
      ),
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(snapshot)));
    renderAdmin();
    const overview = await screen.findByRole("region", { name: "システム全体" });
    expect(overview).toHaveTextContent("全3サービスのうち要確認2件");
    const alarms = within(overview).getByRole("region", { name: "複合アラーム" });
    expect(alarms).toHaveTextContent("重大アラーム1件警告アラーム1件");
    expect(alarms).toHaveTextContent("確認できた原因 3件");
    expect(
      within(alarms)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "/admin#admin-service-ecs",
      "/admin#admin-service-ecs",
      "/admin#admin-service-dynamodb",
    ]);
    const issues = screen.getByRole("region", { name: /^要確認/ });
    expect(
      within(issues)
        .getAllByRole("button")
        .map((button) => button.id),
    ).toEqual(["admin-service-ecs", "admin-service-inspector"]);
  });

  it("keeps alarm counts separate from service states when only alarm collection is partial", async () => {
    const partial = {
      ...statusResponse,
      overall: { ...statusResponse.overall, warningAlarms: 0, activeAlarms: [] },
      sections: statusResponse.sections.filter((section) => section.state === "healthy"),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(response(partial))),
    );
    renderAdmin();
    const overview = within(await screen.findByRole("region", { name: "システム全体" }));
    expect(overview.getByText("全2サービス", { exact: false })).toHaveTextContent(
      "全2サービスのうち要確認0件",
    );
    expect(overview.getByText("注意", { selector: "strong" })).toBeVisible();
    expect(overview.getByText("正常", { selector: "dt" }).parentElement).toHaveTextContent("正常2");
    expect(overview.getByText("警告", { selector: "dt" }).parentElement).toHaveTextContent(
      "警告アラーム0件",
    );
    expect(overview.getByText(/一部の情報/)).toBeVisible();
    expect(screen.queryByRole("region", { name: /^要確認/ })).not.toBeInTheDocument();
  });

  it("recovers an initial failure with GET and shows a fully healthy snapshot", async () => {
    const healthy = {
      ...statusResponse,
      overall: { state: "healthy", criticalAlarms: 0, warningAlarms: 0, partial: false },
      sections: statusResponse.sections.filter((section) => section.state === "healthy"),
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(response(healthy));
    vi.stubGlobal("fetch", fetchMock);
    renderAdmin();
    const retry = await screen.findByRole("button", { name: "もう一度試す" });
    expect(screen.queryByRole("button", { name: "状態を更新" })).not.toBeInTheDocument();
    fireEvent.click(retry);
    const overview = within(await screen.findByRole("region", { name: "システム全体" }));
    expect(overview.getByText("正常", { selector: "strong" })).toBeVisible();
    expect(screen.getByRole("region", { name: /^正常なサービス/ })).toHaveTextContent("ECS");
    expect(screen.queryByRole("region", { name: /^要確認/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      "/api/v1/admin/status",
      "/api/v1/admin/status",
    ]);
  });

  it("shows animated graphical progress while the AWS snapshot is pending", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );

    renderAdmin();

    expect(screen.getByRole("status")).toHaveTextContent("AWSの状態を読み込んでいます");
    expect(screen.getByRole("button", { name: "状態を更新" })).toBeDisabled();
  });

  it("highlights DynamoDB when the affection ranking checkpoint is stale", async () => {
    const warningResponse: AdminStatusResponse = {
      ...statusResponse,
      sections: statusResponse.sections.map((section) =>
        section.service === "dynamodb"
          ? {
              ...section,
              state: "warning",
              summary: "親愛度データの初期化またはランキング更新を確認してください。",
              metrics: section.metrics.map((metric) =>
                metric.name === "affection_ranking_fresh" ? { ...metric, value: false } : metric,
              ),
            }
          : section,
      ),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(response(warningResponse))),
    );

    renderAdmin();

    const toggle = await screen.findByRole("button", { name: /^DynamoDB/ });
    expect(toggle).toHaveAttribute("data-state", "warning");
    expect(toggle).toHaveTextContent(
      "親愛度データの初期化またはランキング更新を確認してください。",
    );
  });

  it("groups image tags and keeps findings visible when translations or details are missing", async () => {
    const responseWithMissingDetails: AdminStatusResponse = {
      ...statusResponse,
      sections: statusResponse.sections.map((section) =>
        section.service === "inspector"
          ? {
              ...section,
              details: {
                kind: "inspector",
                images: [
                  {
                    tags: ["missing-details", "stable"],
                    scanStatus: "ACTIVE",
                    lastScannedAt: "2026-08-24T04:10:00Z",
                    counts: {
                      total: 3,
                      critical: 1,
                      high: 1,
                      medium: 0,
                      low: 0,
                      untriaged: 0,
                    },
                    findings: [
                      {
                        vulnerabilityId: "CVE-2026-12345",
                        severity: "high",
                        summaryJa: null,
                        affectedPackages: [
                          {
                            name: "example-package",
                            installedVersion: "1.0.0",
                            fixedVersion: null,
                            packageManager: "OS",
                          },
                        ],
                        fixAvailable: "NO",
                      },
                    ],
                  },
                ],
              },
            }
          : section,
      ),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(response(responseWithMissingDetails))),
    );

    renderAdmin();

    fireEvent.click(await screen.findByRole("button", { name: /^Inspector/ }));
    const imageHeading = await screen.findByRole("heading", { name: /^missing-details/ });
    expect(within(imageHeading).getByText("missing-details")).toBeVisible();
    expect(within(imageHeading).getByText("stable")).toBeVisible();
    const image = imageHeading.closest("section");
    expect(image).not.toBeNull();
    const inspectorImage = within(image as HTMLElement);
    expect(inspectorImage.getByText("CVE-2026-12345")).toBeVisible();
    expect(inspectorImage.getByText("example-package")).toBeVisible();
    expect(image?.querySelector('[data-pending="true"]')?.textContent).toMatch(/日本語.+準備/u);
    expect(inspectorImage.getByText("合計").parentElement).toHaveTextContent("3");
    expect(
      inspectorImage.queryByText("重大・高の脆弱性は検出されていません。"),
    ).not.toBeInTheDocument();
    expect(
      inspectorImage.getByText("重大・高のうち1件はパッケージ詳細を取得できませんでした。"),
    ).toBeVisible();
  });

  it("refreshes status with the write-boundary headers", async () => {
    const requests: { path: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        requests.push({ path, init });
        return Promise.resolve(response(statusResponse));
      }),
    );

    renderAdmin();
    const refreshButton = await screen.findByRole("button", { name: "状態を更新" });
    await waitFor(() => expect(refreshButton).toBeEnabled());
    fireEvent.click(refreshButton);

    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]?.path).toBe("/api/v1/admin/status/refresh");
    expect(new Headers(requests[1]?.init?.headers).get("X-CSRF-Token")).toBe("csrf-token");
    expect(new Headers(requests[1]?.init?.headers).get("X-Idempotency-Key")).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });
});
