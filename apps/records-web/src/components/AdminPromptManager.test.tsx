import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { AdminPrompts, AdminStatusResponse } from "../api/types";
import { response } from "../test/recordsTestUtils";
import AdminPromptManager from "./AdminPromptManager";

const CURRENT_REVISION = `r${"1".repeat(26)}`;
const LATEST_REVISION = `r${"2".repeat(26)}`;
const PREVIOUS_REVISION = `r${"3".repeat(26)}`;
const SYSTEM_CONFIRMATION = "APPLY SYSTEM PROMPT";
const PROMPTS: AdminPrompts = {
  system: "system prompt",
  moderator: "moderator prompt",
  participantA: "arona prompt",
  participantB: "plana prompt",
  participantC: "abe prompt",
};

const STATUS: AdminStatusResponse = {
  schemaVersion: 1,
  generatedAt: "2026-08-29T03:00:00Z",
  expiresAt: "2026-08-29T03:01:00Z",
  stale: false,
  overall: { state: "healthy", criticalAlarms: 0, warningAlarms: 0, partial: false },
  sections: [
    {
      service: "ecs",
      state: "healthy",
      summary: "Scale-to-Zeroで待機しています。",
      metrics: [
        { name: "desired_count", value: 0 },
        { name: "running_count", value: 0 },
        { name: "runtime_prompt_revision", value: null },
      ],
    },
  ],
};

function currentPrompts(revision = CURRENT_REVISION, prompts = PROMPTS) {
  return {
    schemaVersion: 1,
    mode: "managed",
    activeRevision: revision,
    createdAt: "2026-08-29T03:00:00Z",
    action: "publish",
    prompts,
  } as const;
}

const REVISION_SUMMARY = {
  revision: PREVIOUS_REVISION,
  createdAt: "2026-08-28T03:00:00Z",
  action: "publish",
  baseRevision: null,
  sourceRevision: null,
  checksum: "a".repeat(64),
} as const;

const OLDER_REVISION_SUMMARY = {
  ...REVISION_SUMMARY,
  revision: `r${"6".repeat(26)}`,
  createdAt: "2026-08-27T03:00:00Z",
  checksum: "c".repeat(64),
} as const;

const CURRENT_REVISION_SUMMARY = {
  revision: CURRENT_REVISION,
  createdAt: "2026-08-29T03:00:00Z",
  action: "publish",
  baseRevision: PREVIOUS_REVISION,
  sourceRevision: null,
  checksum: "b".repeat(64),
} as const;

function renderManager(canWrite = true): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AdminPromptManager canWrite={canWrite} csrfToken="csrf-token" />
    </QueryClientProvider>,
  );
  return client;
}

// jsdom has the dialog element but not the top-layer API. Real focus trapping
// and Escape are covered in Playwright.
function openHistory() {
  const dialog = screen.getByRole("dialog", { hidden: true }) as HTMLDialogElement;
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
    dialog.dispatchEvent(new Event("close"));
  };
  fireEvent.click(screen.getByRole("button", { name: "変更履歴を開く" }));
  expect(screen.getByRole("dialog", { name: "変更履歴" })).toBeVisible();
}

function requestPath(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

function requestBody(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== "string") throw new Error("expected JSON request body");
  return JSON.parse(init.body) as unknown;
}

function installApi({
  mode = "managed",
  detailPrompts = { ...PROMPTS, moderator: "previous moderator" },
  olderPrompts,
  applyConflict = false,
  failedPromptReads = [],
}: {
  readonly mode?: "legacy" | "managed";
  readonly detailPrompts?: AdminPrompts;
  readonly olderPrompts?: AdminPrompts;
  readonly applyConflict?: boolean;
  readonly failedPromptReads?: readonly number[];
} = {}) {
  const requests: { path: string; init?: RequestInit }[] = [];
  let promptReads = 0;
  let applyCalls = 0;
  let savedConfiguration: ReturnType<typeof currentPrompts> | null = null;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input);
      requests.push({ path, init });
      if (path === "/api/v1/admin/prompts") {
        promptReads += 1;
        if (failedPromptReads.includes(promptReads)) {
          return Promise.resolve(
            response(
              {
                error: {
                  code: "INTERNAL_ERROR",
                  message: "設定を取得できませんでした。",
                  requestId: "request-id",
                },
              },
              500,
            ),
          );
        }
        if (savedConfiguration !== null) return Promise.resolve(response(savedConfiguration));
        if (mode === "legacy") {
          return Promise.resolve(
            response({
              schemaVersion: 1,
              mode: "legacy",
              activeRevision: null,
              createdAt: null,
              action: null,
              prompts: PROMPTS,
            }),
          );
        }
        return Promise.resolve(
          response(
            promptReads > 1 && applyConflict
              ? currentPrompts(LATEST_REVISION, { ...PROMPTS, participantB: "latest plana" })
              : currentPrompts(),
          ),
        );
      }
      if (path === "/api/v1/admin/status") return Promise.resolve(response(STATUS));
      if (path === "/api/v1/admin/prompts/revisions") {
        return Promise.resolve(
          response({
            schemaVersion: 1,
            items: [
              CURRENT_REVISION_SUMMARY,
              REVISION_SUMMARY,
              ...(olderPrompts ? [OLDER_REVISION_SUMMARY] : []),
            ],
            nextCursor: null,
          }),
        );
      }
      if (path === `/api/v1/admin/prompts/revisions/${PREVIOUS_REVISION}`) {
        return Promise.resolve(
          response({ schemaVersion: 1, ...REVISION_SUMMARY, prompts: detailPrompts }),
        );
      }
      if (
        olderPrompts &&
        path === `/api/v1/admin/prompts/revisions/${OLDER_REVISION_SUMMARY.revision}`
      ) {
        return Promise.resolve(
          response({ schemaVersion: 1, ...OLDER_REVISION_SUMMARY, prompts: olderPrompts }),
        );
      }
      if (path === "/api/v1/admin/prompts/apply") {
        applyCalls += 1;
        if (applyConflict && applyCalls === 1) {
          return Promise.resolve(
            response(
              {
                error: {
                  code: "PROMPT_REVISION_CONFLICT",
                  message: "最新の版を確認してください。",
                  requestId: "request-id",
                },
              },
              409,
            ),
          );
        }
        const sent = requestBody(init) as { readonly prompts: AdminPrompts };
        savedConfiguration = currentPrompts(`r${"4".repeat(26)}`, sent.prompts);
        return Promise.resolve(
          response({ schemaVersion: 1, revision: `r${"4".repeat(26)}`, state: "saved" }),
        );
      }
      if (path === "/api/v1/admin/prompts/rollback") {
        savedConfiguration = currentPrompts(`r${"5".repeat(26)}`, detailPrompts);
        return Promise.resolve(
          response({ schemaVersion: 1, revision: `r${"5".repeat(26)}`, state: "saved" }),
        );
      }
      throw new Error(`unexpected request: ${path}`);
    }),
  );
  return requests;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AdminPromptManager", () => {
  it("lets a non-admin read current and historical prompts without write controls", async () => {
    const requests = installApi();
    renderManager(false);

    expect(await screen.findByRole("region", { name: "プロンプト参照" })).toBeVisible();
    expect(screen.getByText("閲覧専用です。変更の反映と復元は管理者が行えます。")).toBeVisible();
    expect(await screen.findByLabelText("システムプロンプト")).toHaveAttribute("readonly");
    expect(screen.queryByRole("complementary", { name: "反映する内容" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "変更を反映" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "現在の設定を管理版として登録" }),
    ).not.toBeInTheDocument();
    openHistory();
    const previous = await screen.findByText(PREVIOUS_REVISION, { selector: "strong" });
    fireEvent.click(previous.closest("details")!.querySelector("summary")!);
    expect(previous).toBeVisible();
    expect(screen.queryByRole("button", { name: "復元" })).not.toBeInTheDocument();
    expect(screen.getByText("現在の版")).toBeVisible();
    expect(screen.queryByRole("button", { name: "内容を見る" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "変更点を見る" }));

    const comparison = screen.getByRole("region", { name: "変更点の比較" });
    const moderatorSummary = await within(comparison).findByText("事前調査AI");
    expect(moderatorSummary.closest("details")).toHaveAttribute("open");
    const moderatorDiff = within(moderatorSummary.closest("details")!);
    expect(moderatorDiff.getByText("moderator prompt", { selector: "code" })).toBeVisible();
    expect(moderatorDiff.getByText("previous moderator", { selector: "code" })).toBeVisible();
    expect(moderatorDiff.getByText("− 選択した版")).toBeVisible();
    expect(moderatorDiff.getByText("＋ 現在の版")).toBeVisible();
    expect(screen.queryByRole("button", { name: "この版を復元" })).not.toBeInTheDocument();
    expect(
      requests.some(
        ({ path }) =>
          path === "/api/v1/admin/prompts/apply" || path === "/api/v1/admin/prompts/rollback",
      ),
    ).toBe(false);
  });

  it("focuses the comparison and returns to the same revision in the history dialog", async () => {
    const requests = installApi();
    renderManager(false);
    openHistory();
    const trigger = await screen.findByRole("button", { name: "変更点を見る" });
    trigger.focus();
    fireEvent.click(trigger);

    const comparison = await screen.findByRole("region", { name: "変更点の比較" });
    expect(within(comparison).getByRole("heading", { name: "変更点の比較" })).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-pressed", "true");
    expect(trigger).toHaveAccessibleDescription("2026年8月28日 12:00");
    expect(screen.getAllByRole("heading", { name: "2026年8月" })).toHaveLength(1);
    expect(
      within(screen.getByRole("region", { name: "版の一覧" })).queryByRole("region", {
        name: "変更点の比較",
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "一覧に戻る" }));
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-pressed", "false");
    expect(
      requests.filter(({ path }) => path.endsWith(`/revisions/${PREVIOUS_REVISION}`)),
    ).toHaveLength(1);
  });

  it("edits five keyboard tabs and requires exact confirmation for a normalized system change", async () => {
    const requests = installApi();
    renderManager();

    const systemTab = await screen.findByRole("tab", { name: "システム" });
    systemTab.focus();
    await act(async () => {
      fireEvent.keyDown(systemTab, { key: "ArrowRight" });
    });
    expect(screen.getByRole("tab", { name: "事前調査AI" })).toHaveFocus();
    fireEvent.click(systemTab);

    const textarea = screen.getByLabelText("システムプロンプト");
    fireEvent.change(textarea, { target: { value: "updated\r\nsystem e\u0301" } });
    expect(screen.getByText(/17 \/ 3,500 バイト/)).toBeVisible();
    const apply = screen.getByRole("button", { name: "変更を反映" });
    expect(apply).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/変更用確認文字列/), {
      target: { value: SYSTEM_CONFIRMATION },
    });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);

    await waitFor(() =>
      expect(requests.some(({ path }) => path === "/api/v1/admin/prompts/apply")).toBe(true),
    );
    const sent = requests.find(({ path }) => path === "/api/v1/admin/prompts/apply");
    expect(requestBody(sent?.init)).toEqual({
      schemaVersion: 1,
      baseRevision: CURRENT_REVISION,
      prompts: { ...PROMPTS, system: "updated\nsystem é" },
      systemConfirmation: SYSTEM_CONFIRMATION,
    });
    const headers = new Headers(sent?.init?.headers);
    expect(headers.get("X-CSRF-Token")).toBe("csrf-token");
    expect(headers.get("X-Idempotency-Key")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps drafts and exposes unsaved and invalid states on inactive keyboard tabs", async () => {
    installApi();
    renderManager();
    const system = await screen.findByRole("tab", { name: "システム" });
    const abe = screen.getByRole("tab", { name: "安倍晋三AI" });
    const plana = screen.getByRole("tab", { name: "プラナ" });
    system.focus();
    await act(async () => {
      fireEvent.keyDown(system, { key: "End" });
    });
    expect(abe).toHaveFocus();
    const editor = screen.getByRole("textbox", { name: "安倍晋三AIのプロンプト" });
    fireEvent.change(editor, { target: { value: "議事録を確認する。" } });
    await act(async () => {
      fireEvent.keyDown(abe, { key: "ArrowLeft" });
    });
    expect(plana).toHaveFocus();
    const otherEditor = screen.getByRole("textbox", { name: "プラナのプロンプト" });
    fireEvent.change(otherEditor, { target: { value: "　 \n" } });
    expect(otherEditor).toHaveAttribute("aria-invalid", "true");
    await act(async () => {
      fireEvent.keyDown(plana, { key: "Home" });
    });
    expect(system).toHaveFocus();
    expect(system).toHaveAttribute("aria-selected", "true");
    expect(abe).toHaveAccessibleName("安倍晋三AI 未保存");
    expect(plana).toHaveAccessibleName("プラナ 要修正");
    expect(screen.getByRole("button", { name: "変更を反映" })).toBeDisabled();
    await act(async () => {
      fireEvent.keyDown(system, { key: "End" });
    });
    expect(screen.getByRole("textbox", { name: "安倍晋三AIのプロンプト" })).toBe(editor);
    expect(editor).toHaveValue("議事録を確認する。");
    await act(async () => {
      fireEvent.keyDown(abe, { key: "ArrowLeft" });
    });
    fireEvent.change(otherEditor, { target: { value: PROMPTS.participantB } });
    expect(plana).toHaveAccessibleName("プラナ");
    expect(screen.getByRole("button", { name: "変更を反映" })).toBeEnabled();
  });

  it("reviews all changed prompts, preserves raw text, and removes reverted entries", async () => {
    const requests = installApi();
    renderManager();
    const edit = await screen.findByRole("tab", { name: "事前調査AI" });
    fireEvent.click(edit);
    const moderator = screen.getByRole("textbox", { name: "事前調査AIプロンプト" });
    const literal = '<img src="/preview">を原文のまま扱う。';
    fireEvent.change(moderator, {
      target: { value: `${PROMPTS.moderator}\r\n${literal}\n\n追加の注意点` },
    });
    fireEvent.click(screen.getByRole("tab", { name: "プラナ" }));
    fireEvent.change(screen.getByRole("textbox", { name: "プラナのプロンプト" }), {
      target: { value: "別の案を調べます。" },
    });

    const review = within(screen.getByRole("complementary", { name: "反映する内容" }));
    expect(review.getByText("未保存 2件")).toBeVisible();
    expect(review.getByText("追加した行（抜粋）")).toBeVisible();
    expect(review.getByText("削除 0行 追加 3行")).toBeVisible();
    expect(review.getByText("削除 1行 追加 1行")).toBeVisible();
    expect(review.getByText(literal)).toBeVisible();
    expect(review.queryByRole("img")).not.toBeInTheDocument();
    expect(review.getByText("（空行）")).toBeVisible();
    expect(review.queryByText("追加の注意点")).not.toBeInTheDocument();
    fireEvent.click(review.getAllByText("変更前と比べる")[0]);
    expect(await review.findByText("追加の注意点")).toBeVisible();
    expect(review.getByText("追加 4行目")).toBeVisible();

    fireEvent.click(edit);
    fireEvent.change(moderator, { target: { value: PROMPTS.moderator } });
    expect(review.getByText("未保存 1件")).toBeVisible();
    expect(review.queryByText("事前調査AI")).not.toBeInTheDocument();
    expect(requests.some(({ init }) => init?.method === "POST")).toBe(false);
  });

  it("does not split a grapheme at the excerpt boundary or show a diff for invalid input", async () => {
    installApi();
    renderManager();
    fireEvent.click(await screen.findByRole("tab", { name: "アロナ" }));
    const field = screen.getByRole("textbox", { name: "アロナのプロンプト" });
    const prefix = "記".repeat(59) + "👩‍🎓";
    fireEvent.change(field, { target: { value: prefix + "が読む。" } });
    const review = within(screen.getByRole("complementary", { name: "反映する内容" }));
    expect(review.getByText(prefix + "…")).toBeVisible();
    fireEvent.change(field, { target: { value: "あ".repeat(1167) } });
    expect(review.getByText("要修正")).toBeVisible();
    expect(review.queryByText("変更前と比べる")).not.toBeInTheDocument();
    expect(field).toHaveAccessibleDescription(/上限を1バイト超えています/);
    expect(review.getByRole("button", { name: "変更を反映" })).toBeDisabled();
  });

  it("enforces the UTF-8 byte limit after LF and NFC normalization", async () => {
    const requests = installApi();
    renderManager();
    fireEvent.click(await screen.findByRole("tab", { name: "アロナ" }));
    const editor = screen.getByRole("textbox", { name: "アロナのプロンプト" });
    const apply = screen.getByRole("button", { name: "変更を反映" });
    // 1,165 three-byte characters, one LF and the two-byte composed é.
    const prefix = "記".repeat(1165);
    const input = `${prefix}\r\ne\u0301`;
    fireEvent.change(editor, { target: { value: `${input}a` } });
    expect(screen.getByText("3,499 / 3,500 バイト")).toBeVisible();
    expect(apply).toBeEnabled();
    fireEvent.change(editor, { target: { value: `${input}abc` } });
    expect(screen.getByText("3,501 / 3,500 バイト")).toBeVisible();
    expect(editor).toHaveAttribute("aria-invalid", "true");
    expect(apply).toBeDisabled();
    fireEvent.change(editor, { target: { value: `${input}ab` } });
    expect(screen.getByText("3,500 / 3,500 バイト")).toBeVisible();
    expect(apply).toBeEnabled();
    fireEvent.click(apply);
    await waitFor(() => expect(requests.some(({ path }) => path.endsWith("/apply"))).toBe(true));
    expect(requestBody(requests.find(({ path }) => path.endsWith("/apply"))?.init)).toMatchObject({
      prompts: { participantA: `${prefix}\néab` },
      systemConfirmation: null,
    });
  });

  it("allows an unchanged legacy configuration to be registered explicitly", async () => {
    installApi({ mode: "legacy" });
    renderManager();

    const register = await screen.findByRole("button", {
      name: "現在の設定を管理版として登録",
    });
    expect(register).toBeEnabled();
    expect(screen.getAllByText("既存設定").length).toBeGreaterThan(0);
  });

  it("loads revision bodies only after selection and rolls back by creating a new revision", async () => {
    const requests = installApi();
    const client = renderManager();

    openHistory();
    await screen.findByText(PREVIOUS_REVISION, { selector: "strong" });
    expect(requests.some(({ path }) => path.endsWith(`/revisions/${PREVIOUS_REVISION}`))).toBe(
      false,
    );
    const activeRow = screen.getByText(CURRENT_REVISION, { selector: "strong" }).closest("li");
    expect(activeRow).not.toBeNull();
    expect(within(activeRow!).getByText("現在の版")).toBeVisible();
    expect(within(activeRow!).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "内容を見る" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "変更点を見る" }));
    const comparison = screen.getByRole("region", { name: "変更点の比較" });
    const moderatorSummary = await within(comparison).findByText("事前調査AI");
    expect(moderatorSummary.closest("details")).toHaveAttribute("open");
    const moderatorDiff = within(moderatorSummary.closest("details")!);
    expect(moderatorDiff.getByText("moderator prompt", { selector: "code" })).toBeVisible();
    expect(moderatorDiff.getByText("previous moderator", { selector: "code" })).toBeVisible();
    expect(
      moderatorDiff
        .getByText("previous moderator", { selector: "code" })
        .closest('[data-kind="removed"]'),
    ).not.toBeNull();
    expect(
      moderatorDiff
        .getByText("moderator prompt", { selector: "code" })
        .closest('[data-kind="added"]'),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "この版を復元" }));
    fireEvent.click(screen.getByRole("button", { name: "新しい版として復元" }));

    await waitFor(() =>
      expect(requests.some(({ path }) => path === "/api/v1/admin/prompts/rollback")).toBe(true),
    );
    const sent = requests.find(({ path }) => path === "/api/v1/admin/prompts/rollback");
    expect(requestBody(sent?.init)).toEqual({
      schemaVersion: 1,
      baseRevision: CURRENT_REVISION,
      sourceRevision: PREVIOUS_REVISION,
      systemConfirmation: null,
    });
    expect(await screen.findByText(/を復元版として保存しました/)).toBeVisible();
    expect(screen.queryByRole("region", { name: "変更点の比較" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText(/を復元版として保存しました/).closest("output")).toHaveFocus();
    expect(client.getQueryData(["admin", "prompt-revision", PREVIOUS_REVISION])).toBeUndefined();
  });

  it("resets system confirmation on revision changes and returns focus to the rollback trigger", async () => {
    const requests = installApi({
      detailPrompts: { ...PROMPTS, system: "ひとつ前の共通指示" },
      olderPrompts: { ...PROMPTS, system: "ふたつ前の共通指示" },
    });
    renderManager();
    openHistory();
    const previous = await screen.findByText(PREVIOUS_REVISION, { selector: "strong" });
    const older = screen.getByText(OLDER_REVISION_SUMMARY.revision, { selector: "strong" });
    const restore = within(previous.closest("li")!).getByRole("button", { name: "復元" });
    const compare = within(older.closest("li")!).getByRole("button", { name: "変更点を見る" });
    restore.focus();
    fireEvent.click(restore);
    const confirmation = await screen.findByLabelText(/復元用確認文字列/);
    const submit = screen.getByRole("button", { name: "新しい版として復元" });
    expect(submit).toBeDisabled();
    fireEvent.change(confirmation, { target: { value: SYSTEM_CONFIRMATION } });
    expect(submit).toBeEnabled();

    compare.focus();
    fireEvent.click(compare);
    expect(await screen.findByText("ふたつ前の共通指示", { selector: "code" })).toBeVisible();
    expect(screen.queryByLabelText(/復元用確認文字列/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新しい版として復元" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "この版を復元" })).toBeEnabled();

    restore.focus();
    fireEvent.click(restore);
    expect(await screen.findByLabelText(/復元用確認文字列/)).toHaveValue("");
    expect(screen.getByRole("button", { name: "新しい版として復元" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "一覧に戻る" }));
    expect(restore).toHaveFocus();
    expect(requests.some(({ path }) => path.endsWith("/rollback"))).toBe(false);
  });

  it("preserves a local draft on 409 and rebases only after explicit confirmation", async () => {
    const requests = installApi({ applyConflict: true });
    renderManager();

    const textarea = await screen.findByLabelText("システムプロンプト");
    fireEvent.change(textarea, { target: { value: "local draft" } });
    fireEvent.change(screen.getByLabelText(/変更用確認文字列/), {
      target: { value: SYSTEM_CONFIRMATION },
    });
    fireEvent.click(screen.getByRole("button", { name: "変更を反映" }));

    expect(await screen.findByText("別の画面で新しい版が保存されました。")).toBeVisible();
    expect(textarea).toHaveValue("local draft");
    expect(screen.getByRole("button", { name: "変更を反映" })).toBeDisabled();
    expect(screen.getByText("− 最新の版")).toBeVisible();
    expect(screen.getByText("＋ 下書き")).toBeVisible();
    expect(screen.getByText("local draft", { selector: "tr[data-kind=added] code" })).toBeVisible();
    fireEvent.click(screen.getByText("プラナ", { selector: "summary" }));
    expect(
      await screen.findByText("latest plana", { selector: "tr[data-kind=removed] code" }),
    ).toBeVisible();
    expect(
      screen.getByText(PROMPTS.participantB, { selector: "tr[data-kind=added] code" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "最新の版を基準にする" }));
    expect(textarea).toHaveValue("local draft");
    fireEvent.click(screen.getByRole("button", { name: "変更を反映" }));

    await waitFor(() =>
      expect(requests.filter(({ path }) => path === "/api/v1/admin/prompts/apply")).toHaveLength(2),
    );
    const second = requests.filter(({ path }) => path === "/api/v1/admin/prompts/apply")[1];
    expect(requestBody(second?.init)).toMatchObject({ baseRevision: LATEST_REVISION });
  });

  it("keeps a draft editable when a background prompt refresh fails", async () => {
    installApi({ failedPromptReads: [2] });
    const client = renderManager();
    const textarea = await screen.findByLabelText("システムプロンプト");
    fireEvent.change(textarea, { target: { value: "local draft" } });

    await act(async () => client.refetchQueries({ queryKey: ["admin", "prompts"], exact: true }));

    expect(await screen.findByText("設定を更新できませんでした")).toBeVisible();
    expect(textarea).toBeVisible();
    expect(textarea).toHaveValue("local draft");
    fireEvent.change(textarea, { target: { value: "continued draft" } });
    expect(textarea).toHaveValue("continued draft");
  });

  it("does not adopt cached data as the latest revision when conflict recovery fails", async () => {
    const requests = installApi({ applyConflict: true, failedPromptReads: [2] });
    renderManager();
    const textarea = await screen.findByLabelText("システムプロンプト");
    fireEvent.change(textarea, { target: { value: "local draft" } });
    fireEvent.change(screen.getByLabelText(/変更用確認文字列/), {
      target: { value: SYSTEM_CONFIRMATION },
    });
    fireEvent.click(screen.getByRole("button", { name: "変更を反映" }));

    expect(await screen.findByText("最新の版を取得できませんでした")).toBeVisible();
    expect(textarea).toHaveValue("local draft");
    expect(screen.queryByRole("button", { name: "最新の版を基準にする" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "変更を反映" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "もう一度試す" }));
    fireEvent.click(await screen.findByRole("button", { name: "最新の版を基準にする" }));
    expect(textarea).toHaveValue("local draft");
    fireEvent.click(screen.getByRole("button", { name: "変更を反映" }));

    await waitFor(() =>
      expect(requests.filter(({ path }) => path === "/api/v1/admin/prompts/apply")).toHaveLength(2),
    );
    expect(
      requestBody(requests.filter(({ path }) => path.endsWith("/apply"))[1]?.init),
    ).toMatchObject({
      baseRevision: LATEST_REVISION,
    });
  });

  it("distinguishes a saved write from a failed refresh without repeating the POST", async () => {
    const requests = installApi({ failedPromptReads: [2] });
    renderManager();
    const textarea = await screen.findByLabelText("システムプロンプト");
    fireEvent.change(textarea, { target: { value: "saved draft" } });
    fireEvent.change(screen.getByLabelText(/変更用確認文字列/), {
      target: { value: SYSTEM_CONFIRMATION },
    });
    fireEvent.click(screen.getByRole("button", { name: "変更を反映" }));

    expect(await screen.findByText("保存した設定を再取得できませんでした")).toBeVisible();
    expect(screen.getByText(/版 .* を保存しました。/)).toBeVisible();
    expect(textarea).toHaveValue("saved draft");
    expect(screen.getByRole("button", { name: "変更を反映" })).toBeDisabled();
    // Editing while synchronization is unavailable must also survive a successful retry.
    fireEvent.change(textarea, { target: { value: "next local draft" } });
    fireEvent.click(screen.getByRole("button", { name: "もう一度試す" }));
    await waitFor(() =>
      expect(screen.queryByText("保存した設定を再取得できませんでした")).not.toBeInTheDocument(),
    );
    expect(textarea).toHaveValue("next local draft");
    expect(requests.filter(({ path }) => path === "/api/v1/admin/prompts/apply")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText(/変更用確認文字列/), {
      target: { value: SYSTEM_CONFIRMATION },
    });
    fireEvent.click(screen.getByRole("button", { name: "変更を反映" }));
    await waitFor(() =>
      expect(requests.filter(({ path }) => path === "/api/v1/admin/prompts/apply")).toHaveLength(2),
    );
    expect(
      requestBody(requests.filter(({ path }) => path.endsWith("/apply"))[1]?.init),
    ).toMatchObject({
      baseRevision: `r${"4".repeat(26)}`,
      prompts: { system: "next local draft" },
    });
  });

  it("preserves edits made during a save and prevents a second in-flight write", async () => {
    const requests = installApi();
    const originalFetch = fetch;
    const { promise: saveGate, resolve: resolveSave } = Promise.withResolvers<void>();
    let writes = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (requestPath(input).endsWith("/apply")) {
          writes += 1;
          return saveGate.then(() => originalFetch(input, init));
        }
        return originalFetch(input, init);
      }),
    );
    renderManager();
    const textarea = await screen.findByLabelText("システムプロンプト");
    fireEvent.change(textarea, { target: { value: "submitted draft" } });
    fireEvent.change(screen.getByLabelText(/変更用確認文字列/), {
      target: { value: SYSTEM_CONFIRMATION },
    });
    fireEvent.click(screen.getByRole("button", { name: "変更を反映" }));
    await waitFor(() => expect(writes).toBe(1));

    fireEvent.change(textarea, { target: { value: "newer local draft" } });
    expect(screen.getByRole("button", { name: "保存しています" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "保存しています" }));
    await act(async () => resolveSave());

    expect(await screen.findByText(/を保存しました/)).toBeVisible();
    expect(textarea).toHaveValue("newer local draft");
    expect(writes).toBe(1);
    expect(requestBody(requests.find(({ path }) => path.endsWith("/apply"))?.init)).toMatchObject({
      prompts: { system: "submitted draft" },
    });
  });

  it("does not persist prompt bodies or idempotency identifiers in browser storage", async () => {
    const storageWrite = vi.spyOn(Storage.prototype, "setItem");
    installApi();
    renderManager();
    const textarea = await screen.findByLabelText("システムプロンプト");
    fireEvent.change(textarea, { target: { value: "local-only body" } });
    fireEvent.change(screen.getByLabelText(/変更用確認文字列/), {
      target: { value: SYSTEM_CONFIRMATION },
    });
    fireEvent.click(screen.getByRole("button", { name: "変更を反映" }));
    await screen.findByText(/を保存しました/);

    expect(storageWrite).not.toHaveBeenCalled();
    expect(localStorage).toHaveLength(0);
    expect(sessionStorage).toHaveLength(0);
  });
});
