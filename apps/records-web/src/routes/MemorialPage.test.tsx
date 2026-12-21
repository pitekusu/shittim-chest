import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  getMemorialMemory,
  getMemorialState,
  prepareMemorialUpload,
  queueMemorialGeneration,
  resetMemorial,
  uploadMemorialSource,
} from "../api/memorial";
import { RecordsApiError } from "../api/http";
import type {
  MemoryResponse,
  MemorialStateResponse,
  RequesterSummary,
  UploadResponse,
} from "../api/types";
import { mockMediaQuery } from "../test/mediaQuery";
import MemorialPage from "./MemorialPage";

vi.mock("../api/memorial", () => ({
  getMemorialMemory: vi.fn<typeof import("../api/memorial").getMemorialMemory>(),
  getMemorialState: vi.fn<typeof import("../api/memorial").getMemorialState>(),
  prepareMemorialUpload: vi.fn<typeof import("../api/memorial").prepareMemorialUpload>(),
  queueMemorialGeneration: vi.fn<typeof import("../api/memorial").queueMemorialGeneration>(),
  resetMemorial: vi.fn<typeof import("../api/memorial").resetMemorial>(),
  uploadMemorialSource: vi.fn<typeof import("../api/memorial").uploadMemorialSource>(),
}));

const getMemoryMock = vi.mocked(getMemorialMemory);
const getStateMock = vi.mocked(getMemorialState);
const prepareUploadMock = vi.mocked(prepareMemorialUpload);
const queueGenerationMock = vi.mocked(queueMemorialGeneration);
const resetMock = vi.mocked(resetMemorial);
const uploadSourceMock = vi.mocked(uploadMemorialSource);

const REQUESTER: RequesterSummary = {
  displayName: "先生",
  avatar: {
    kind: "placeholder",
    url: null,
    alt: "先生のアバター",
    fallbackVariant: "cyan",
  },
};

function lockedState(cycle = 1): MemorialStateResponse {
  return {
    schemaVersion: 1,
    state: "locked",
    cycle,
    resetCount: cycle - 1,
    unlockedParticipant: null,
    unlockedAt: null,
    uploadReady: false,
    latestReadyCycle: null,
    memories: [],
  };
}

function unlockedState(
  state: "unlocked" | "queued" | "generating" | "failed" = "unlocked",
  uploadReady = false,
): MemorialStateResponse {
  return {
    schemaVersion: 1,
    state,
    cycle: 1,
    resetCount: 0,
    unlockedParticipant: "participant-a",
    unlockedAt: "2026-09-03T01:00:00Z",
    uploadReady,
    latestReadyCycle: null,
    memories: [],
  };
}

const MEMORY_SUMMARIES: MemorialStateResponse["memories"] = [
  {
    cycle: 1,
    participant: "participant-a",
    unlockedAt: "2026-09-01T01:00:00Z",
    generatedAt: "2026-09-01T01:05:00Z",
  },
  {
    cycle: 2,
    participant: "participant-b",
    unlockedAt: "2026-09-03T01:00:00Z",
    generatedAt: "2026-09-03T01:05:00Z",
  },
];

function resetLockedState(): MemorialStateResponse {
  return {
    ...lockedState(2),
    latestReadyCycle: 1,
    memories: [MEMORY_SUMMARIES[0]!],
  };
}

function readyState(): MemorialStateResponse {
  return {
    schemaVersion: 1,
    state: "ready",
    cycle: 2,
    resetCount: 1,
    unlockedParticipant: "participant-b",
    unlockedAt: "2026-09-03T01:00:00Z",
    uploadReady: false,
    latestReadyCycle: 2,
    memories: MEMORY_SUMMARIES,
  };
}

function sameCycleReadyState(): MemorialStateResponse {
  return {
    ...unlockedState(),
    state: "ready",
    uploadReady: false,
    latestReadyCycle: 1,
    memories: [MEMORY_SUMMARIES[0]!],
  };
}

function memory(cycle: 1 | 2): MemoryResponse {
  const participant = cycle === 1 ? "participant-a" : "participant-b";
  const participantName = cycle === 1 ? "アロナ" : "プラナ";
  const summary = MEMORY_SUMMARIES[cycle - 1]!;
  return {
    schemaVersion: 1,
    cycle,
    participant,
    unlockedAt: summary.unlockedAt,
    generatedAt: summary.generatedAt,
    image: {
      url: `https://records.example.invalid/memorial-${cycle}.webp`,
      width: 1920,
      height: 1080,
      alt: `${participantName}とのメモリアルロビー`,
    },
    narrative: `${participantName}との思い出です。`,
  };
}

function uploadTicket(): UploadResponse {
  return {
    schemaVersion: 1,
    cycle: 1,
    method: "POST",
    uploadUrl: "https://upload.example.invalid/",
    expiresAt: "2026-09-03T01:10:00Z",
    fields: {
      key: "uploads/opaque-source",
      "Content-Type": "image/png",
      "x-amz-checksum-sha256": "A".repeat(43) + "=",
      "x-amz-algorithm": "AWS4-HMAC-SHA256",
      "x-amz-credential": "credential/scope",
      "x-amz-date": "20260903T010000Z",
      policy: "cG9saWN5",
      "x-amz-signature": "d".repeat(64),
    },
  };
}

function createClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
}

function renderMemorial(state?: MemorialStateResponse, client = createClient()) {
  if (state !== undefined) {
    client.setQueryData(["memorial"], state);
    getStateMock.mockResolvedValue(state);
  }
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <MemorialPage csrfToken="csrf-token" requester={REQUESTER} />
      </QueryClientProvider>,
    ),
  };
}

async function finishEntry(): Promise<void> {
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  expect(screen.getByRole("heading", { name: "メモリアルロビー" })).toHaveFocus();
}

async function enterMemorial(state = unlockedState(), client = createClient()) {
  vi.useFakeTimers();
  const view = renderMemorial(state, client);
  await finishEntry();
  vi.useRealTimers();
  return view;
}

function selectImage(source: File): HTMLInputElement {
  const input = screen.getByLabelText<HTMLInputElement>("メモリアル用の画像を選択");
  fireEvent.change(input, { target: { files: [source] } });
  // jsdom does not populate the browser's fake path when files are assigned.
  Object.defineProperty(input, "value", {
    configurable: true,
    value: `C:\\fakepath\\${source.name}`,
    writable: true,
  });
  return input;
}

function confirmGeneration(): void {
  fireEvent.click(screen.getByRole("button", { name: "生成前の確認に進む" }));
  fireEvent.click(screen.getByRole("button", { name: "一度だけ生成する" }));
}

function confirmReset(): void {
  fireEvent.click(screen.getByRole("button", { name: "親愛度をリセット" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "親愛度をリセットしますか？" })).getByRole("button", {
      name: "500点にリセット",
    }),
  );
}

beforeEach(() => {
  getMemoryMock.mockReset();
  getStateMock.mockReset();
  prepareUploadMock.mockReset();
  queueGenerationMock.mockReset();
  resetMock.mockReset();
  uploadSourceMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("MemorialPage", () => {
  it("cancels owner state and selected memory reads when their view disappears", async () => {
    const pendingState = Promise.withResolvers<MemorialStateResponse>();
    getStateMock.mockReturnValue(pendingState.promise);
    const stateView = renderMemorial();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));
    const stateSignal = getStateMock.mock.calls[0]?.[0];
    expect(stateSignal).toBeInstanceOf(AbortSignal);
    stateView.unmount();
    expect(stateSignal?.aborted).toBe(true);

    getMemoryMock.mockReturnValue(Promise.withResolvers<MemoryResponse>().promise);
    const memoryView = renderMemorial(readyState());
    await waitFor(() => expect(getMemoryMock).toHaveBeenCalledTimes(1));
    const memorySignal = getMemoryMock.mock.calls[0]?.[1];
    expect(memorySignal).toBeInstanceOf(AbortSignal);
    memoryView.unmount();
    expect(memorySignal?.aborted).toBe(true);
  });

  it("keeps existing artwork and narrative after a failed state refresh and blocks reset until fresh success", async () => {
    getMemoryMock.mockResolvedValue(memory(2));
    const { client } = await enterMemorial(readyState());
    const artwork = await screen.findByRole("img", { name: "プラナとのメモリアルロビー" });
    getStateMock.mockRejectedValueOnce(
      new RecordsApiError(
        503,
        "MEMORIAL_STATE_INVALID",
        "状態の更新を確認できません。",
        "request-state",
      ),
    );
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["memorial"], exact: true });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("最新の状態を確認できませんでした");
    expect(screen.getByRole("img", { name: "プラナとのメモリアルロビー" })).toBe(artwork);
    expect(screen.getByText("プラナとの思い出です。")).toBeVisible();
    expect(screen.getByRole("button", { name: "親愛度をリセット" })).toBeDisabled();
    expect(
      screen.queryByRole("heading", { name: "メモリアルロビーを開けません" }),
    ).not.toBeInTheDocument();
    const fresh = Promise.withResolvers<MemorialStateResponse>();
    getStateMock.mockReturnValueOnce(fresh.promise);
    fireEvent.click(screen.getByRole("button", { name: "最新の状態を確認" }));
    expect(screen.getByRole("button", { name: "親愛度をリセット" })).toBeDisabled();
    await act(async () => {
      fresh.resolve(readyState());
      await fresh.promise;
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "親愛度をリセット" })).toBeEnabled(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(queueGenerationMock).not.toHaveBeenCalled();
    expect(resetMock).not.toHaveBeenCalled();
  });

  it("preserves a selected image and disables a pending confirmation when a state refresh fails", async () => {
    const { client } = await enterMemorial(unlockedState());
    selectImage(new File([Uint8Array.of(1)], "selected.png", { type: "image/png" }));
    fireEvent.click(screen.getByRole("button", { name: "生成前の確認に進む" }), { detail: 1 });
    const dialog = screen.getByRole("dialog", { name: "アロナとの思い出を生成しますか？" });
    expect(dialog).toHaveAttribute("data-pointer-initiated", "true");
    expect(within(dialog).getByRole("button", { name: "キャンセル" })).toHaveFocus();
    getStateMock.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["memorial"], exact: true });
    });
    const confirm = within(dialog).getByRole("button", { name: "一度だけ生成する" });
    await waitFor(() => expect(confirm).toBeDisabled());
    fireEvent.click(confirm);
    expect(prepareUploadMock).not.toHaveBeenCalled();
    expect(queueGenerationMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    expect(screen.getByText(/selected\.png/)).toBeVisible();
    expect(screen.getByRole("button", { name: "生成前の確認に進む" })).toBeDisabled();
  });

  it("retains an accepted memory after a background memory read fails and retries only its details", async () => {
    getMemoryMock.mockResolvedValue(memory(2));
    const { client } = await enterMemorial(readyState());
    const artwork = await screen.findByRole("img", { name: "プラナとのメモリアルロビー" });
    getMemoryMock.mockRejectedValueOnce(
      new RecordsApiError(
        503,
        "MEMORIAL_MEMORY_UNAVAILABLE",
        "思い出を更新できません。",
        "request-memory",
      ),
    );
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["memorial", "memory"] });
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("思い出を更新できません。");
    expect(screen.getByRole("img", { name: "プラナとのメモリアルロビー" })).toBe(artwork);
    expect(screen.getByText("プラナとの思い出です。")).toBeVisible();
    getMemoryMock.mockResolvedValueOnce(memory(2));
    fireEvent.click(screen.getByRole("button", { name: "もう一度読み込む" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByRole("img", { name: "プラナとのメモリアルロビー" })).toBeVisible();
    expect(getStateMock).not.toHaveBeenCalled();
    expect(queueGenerationMock).not.toHaveBeenCalled();
  });

  it("shows the locked explanation without playing the entry transition", () => {
    renderMemorial(lockedState());

    expect(screen.getByRole("heading", { name: "メモリアルロビー" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "メモリアルロビーは未解放です" })).toBeVisible();
    expect(screen.getByText("1回目")).toBeVisible();
    expect(screen.queryByLabelText("メモリアルロビーへログインしています")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("メモリアル用の画像を選択")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "親愛度をリセット" })).not.toBeInTheDocument();
  });

  it.each([
    [false, 5_000],
    [true, 3_000],
  ] as const)(
    "keeps the lobby inert with reduced motion = %s for %i ms on direct entry",
    async (reducedMotion, duration) => {
      mockMediaQuery("(prefers-reduced-motion: reduce)", reducedMotion);
      vi.useFakeTimers();
      renderMemorial(unlockedState());

      const transition = screen.getByLabelText("メモリアルロビーへログインしています");
      expect(transition).toHaveAttribute("aria-busy", "true");
      expect(transition.parentElement).toBe(document.body);
      expect(transition).toHaveAttribute("open");
      expect(transition).toHaveFocus();
      expect(fireEvent(transition, new Event("cancel", { bubbles: false, cancelable: true }))).toBe(
        false,
      );
      expect(transition).toHaveAttribute("open");
      expect(screen.getByRole("heading", { name: /先生\s*さんへ/u })).toBeVisible();

      const lobby = screen.getByRole("heading", { name: "メモリアルロビー" });
      expect(lobby.closest("[inert]")).not.toBeNull();
      await act(async () => vi.advanceTimersByTime(duration - 1));
      expect(transition).toBeInTheDocument();
      await act(async () => vi.advanceTimersByTime(1));

      expect(transition).not.toBeInTheDocument();
      const heading = screen.getByRole("heading", { name: "メモリアルロビー" });
      expect(heading).toBe(lobby);
      expect(heading.closest("[inert]")).toBeNull();
      expect(heading).toBeVisible();
      expect(heading).toHaveFocus();
    },
  );

  it("releases the lobby without replaying the envelope when motion is reduced during the slide", async () => {
    const motion = mockMediaQuery("(prefers-reduced-motion: reduce)", false);
    vi.useFakeTimers();
    renderMemorial(unlockedState());
    await act(async () => vi.advanceTimersByTime(3_700));
    expect(screen.getByRole("dialog")).toHaveFocus();
    act(() => motion.change(true));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "メモリアルロビー" })).toHaveFocus();
  });

  it("keeps the envelope sealed without targeting a temporary heading while checking admission", () => {
    getStateMock.mockReturnValue(new Promise<MemorialStateResponse>(() => undefined));

    renderMemorial();

    const entry = screen.getByRole("dialog", { name: "メモリアルロビーの入室を確認しています" });
    expect(entry).toHaveFocus();
    expect(within(entry).getByRole("heading")).not.toHaveAttribute("tabindex");
    expect(entry.querySelector("[data-open]")).toBeNull();
    expect(screen.queryByText("思い出を確認しています")).not.toBeInTheDocument();
    expect(screen.queryByText(/アロナ/u)).not.toBeInTheDocument();
  });

  it.each([
    [1_500, 5_000, false],
    [9_000, 5_000, false],
    [1_500, 1_500, true],
    [9_000, 1_000, true],
  ] as const)(
    "after a %i ms lookup leaves %i ms to open with reduced motion = %s",
    async (lookUp, remaining, reducedMotion) => {
      mockMediaQuery("(prefers-reduced-motion: reduce)", reducedMotion);
      vi.useFakeTimers();
      getStateMock.mockReturnValue(new Promise<MemorialStateResponse>(() => undefined));
      const { client } = renderMemorial();
      const entry = screen.getByRole("dialog");
      await act(async () => vi.advanceTimersByTimeAsync(lookUp));
      expect(entry).toHaveAttribute("data-checking");
      await act(async () => {
        client.setQueryData(["memorial"], unlockedState());
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(screen.getByLabelText("メモリアルロビーへログインしています")).toBe(entry);
      expect(entry).toHaveTextContent("アロナとの思い出をひらいています");
      await act(async () => vi.advanceTimersByTimeAsync(remaining - 2));
      expect(entry).toBeInTheDocument();
      await act(async () => vi.advanceTimersByTimeAsync(2));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "メモリアルロビー" })).toHaveFocus();
    },
  );

  it("stops the sealed entrance immediately if the owner has not unlocked the lobby", async () => {
    const pending = Promise.withResolvers<MemorialStateResponse>();
    getStateMock.mockReturnValue(pending.promise);
    renderMemorial();
    expect(screen.getByRole("dialog")).toHaveAttribute("data-checking");
    pending.resolve(lockedState());
    expect(await screen.findByText("メモリアルロビーは未解放です")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("can cancel a stalled lookup without opening the lobby and retry it", async () => {
    getStateMock
      .mockReturnValueOnce(new Promise<MemorialStateResponse>(() => undefined))
      .mockResolvedValueOnce(lockedState());
    renderMemorial();
    const [signal] = getStateMock.mock.calls[0]!;
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(await screen.findByText("入室の確認を中断しました")).toBeVisible();
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("メモリアルロビーは未解放です")).toBeVisible();
  });

  it("does not restart the entry timer when memorial state refreshes", async () => {
    vi.useFakeTimers();
    const { client } = renderMemorial(unlockedState());

    const transition = screen.getByLabelText("メモリアルロビーへログインしています");
    await act(async () => vi.advanceTimersByTime(4_999));

    await act(async () => {
      client.setQueryData(["memorial"], {
        ...unlockedState(),
        uploadReady: true,
      });
    });
    expect(transition).toBeInTheDocument();

    await act(async () => vi.advanceTimersByTime(1));

    expect(transition).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "メモリアルロビー" })).toBeVisible();
  });

  it("refreshes a stable locked state and starts entry when the lobby unlocks", async () => {
    vi.useFakeTimers();
    const client = createClient();
    client.setQueryData(["memorial"], lockedState());
    getStateMock.mockResolvedValue(unlockedState());
    render(
      <QueryClientProvider client={client}>
        <MemorialPage csrfToken="csrf-token" requester={REQUESTER} />
      </QueryClientProvider>,
    );

    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(getStateMock).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await act(async () => vi.advanceTimersByTimeAsync(1));

    expect(getStateMock).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("メモリアルロビーへログインしています")).toBeVisible();
  });

  it.each([
    ["queued", "メモリアル生成を受け付けました"],
    ["generating", "ふたりの思い出をつくっています"],
  ] as const)("renders the %s state as indeterminate progress", async (state, message) => {
    vi.useFakeTimers();
    renderMemorial(unlockedState(state));

    await finishEntry();

    expect(screen.getByText(message)).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuetext",
      `${state === "queued" ? 2 : 3} / 4 工程：${message}`,
    );
    expect(screen.getByText("3分程度")).toBeVisible();
    const steps = within(screen.getByRole("list", { name: "生成の工程" })).getAllByRole("listitem");
    expect(steps[state === "queued" ? 1 : 2]).toHaveAttribute("aria-current", "step");
    expect(steps[state === "queued" ? 1 : 2]).not.toHaveAttribute("data-done", "true");
    expect(steps[0]).toHaveAttribute("data-done", "true");
    expect(screen.getByRole("progressbar", { name: "メモリアル生成の進捗" })).not.toHaveAttribute(
      "value",
    );
    expect(screen.queryByLabelText("メモリアル用の画像を選択")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "親愛度をリセット" })).not.toBeInTheDocument();
  });

  it("selects a file, clears the input after generation, and calls APIs in order", async () => {
    const state = unlockedState();
    const ticket = uploadTicket();
    prepareUploadMock.mockResolvedValue(ticket);
    uploadSourceMock.mockResolvedValue(undefined);
    queueGenerationMock.mockResolvedValue(unlockedState("queued"));
    await enterMemorial(state);

    expect(screen.getByRole("heading", { name: "アロナとの思い出" })).toBeVisible();
    const input = screen.getByLabelText("メモリアル用の画像を選択");
    const generateButton = screen.getByRole("button", { name: "生成前の確認に進む" });
    expect(input).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
    expect(input).toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: /画像を選択/ })).toBeEnabled();
    expect(generateButton).toBeDisabled();

    fireEvent.change(input, {
      target: { files: [new File(["not-an-image"], "source.gif", { type: "image/gif" })] },
    });
    expect(screen.getByRole("alert")).toHaveTextContent("JPEG、PNG、WebPのいずれか");
    expect(generateButton).toBeDisabled();

    const source = new File([Uint8Array.of(1, 2, 3)], "memory.png", { type: "image/png" });
    selectImage(source);
    expect(screen.getByText(/memory\.png/)).toBeVisible();
    expect(generateButton).toBeEnabled();
    generateButton.focus();
    fireEvent.click(generateButton);

    const dialog = screen.getByRole("dialog", { name: "アロナとの思い出を生成しますか？" });
    expect(within(dialog).getByRole("button", { name: "キャンセル" })).toHaveFocus();
    expect(dialog).toHaveTextContent(
      "1回目に生成できるのは一度だけです。画像は後から変更できません。",
    );
    expect(within(dialog).getByText("一度だけ", { selector: "strong" })).toBeVisible();
    expect(within(dialog).getByText("選んだ画像を記念画像の生成に使います。")).toBeVisible();
    fireEvent(dialog, new Event("cancel", { bubbles: false, cancelable: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(generateButton).toHaveFocus();
    fireEvent.click(generateButton);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "一度だけ生成する" }),
    );

    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("heading", { name: "メモリアルロビー" })).toHaveFocus();
    expect(prepareUploadMock).toHaveBeenCalledWith(
      source,
      1,
      "csrf-token",
      expect.stringMatching(/^memorial-/),
    );
    expect(uploadSourceMock).toHaveBeenCalledWith(ticket, source);
    expect(queueGenerationMock).toHaveBeenCalledWith(
      1,
      "GENERATE MEMORIAL",
      "csrf-token",
      expect.stringMatching(/^memorial-/),
    );
    expect(prepareUploadMock.mock.invocationCallOrder[0]).toBeLessThan(
      uploadSourceMock.mock.invocationCallOrder[0]!,
    );
    expect(uploadSourceMock.mock.invocationCallOrder[0]).toBeLessThan(
      queueGenerationMock.mock.invocationCallOrder[0]!,
    );
    expect(await screen.findByText("メモリアル生成を受け付けました")).toBeVisible();
    expect(input).toHaveValue("");
    expect(screen.queryByRole("img", { name: "選択した画像のプレビュー" })).not.toBeInTheDocument();
  });

  it("previews a selected local image without uploading or storing it and clears an invalid replacement", async () => {
    const store = vi.spyOn(Storage.prototype, "setItem");
    await enterMemorial(unlockedState());
    expect(screen.queryByRole("img", { name: "選択した画像のプレビュー" })).not.toBeInTheDocument();

    const input = selectImage(
      new File([Uint8Array.of(1, 2, 3)], "preview.png", { type: "image/png" }),
    );

    expect(await screen.findByRole("img", { name: "選択した画像のプレビュー" })).toHaveAttribute(
      "src",
      "data:image/png;base64,AQID",
    );
    expect(prepareUploadMock).not.toHaveBeenCalled();
    expect(uploadSourceMock).not.toHaveBeenCalled();
    expect(queueGenerationMock).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();

    fireEvent.change(input, {
      target: { files: [new File(["unsupported"], "replacement.gif", { type: "image/gif" })] },
    });

    expect(screen.queryByRole("img", { name: "選択した画像のプレビュー" })).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("JPEG、PNG、WebPのいずれか");
    expect(screen.getByRole("button", { name: "生成前の確認に進む" })).toBeDisabled();
  });

  it("reuses both idempotency keys and the upload ticket across safe retries", async () => {
    const state = unlockedState();
    const ticket = uploadTicket();
    prepareUploadMock
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce(ticket);
    uploadSourceMock.mockRejectedValueOnce(new Error("upload interrupted")).mockResolvedValueOnce();
    queueGenerationMock.mockResolvedValue(unlockedState("queued"));
    await enterMemorial(state);

    const source = new File([Uint8Array.of(1, 2, 3)], "memory.png", { type: "image/png" });
    selectImage(source);
    confirmGeneration();

    const prepareRetry = await screen.findByRole("button", { name: "生成準備を再試行" });
    const firstPrepareKey = prepareUploadMock.mock.calls[0]?.[3];
    fireEvent.click(prepareRetry);
    const uploadRetry = await screen.findByRole("button", { name: "画像アップロードを再試行" });
    expect(prepareUploadMock.mock.calls[1]?.[3]).toBe(firstPrepareKey);
    fireEvent.click(uploadRetry);

    expect(await screen.findByText("メモリアル生成を受け付けました")).toBeVisible();
    expect(prepareUploadMock).toHaveBeenCalledTimes(2);
    expect(uploadSourceMock).toHaveBeenCalledTimes(2);
    expect(uploadSourceMock).toHaveBeenNthCalledWith(1, ticket, source);
    expect(uploadSourceMock).toHaveBeenNthCalledWith(2, ticket, source);
    expect(queueGenerationMock).toHaveBeenCalledTimes(1);
  });

  it("allows an expired upload reservation to be replaced after a reload", async () => {
    const ticket = uploadTicket();
    prepareUploadMock.mockResolvedValue(ticket);
    uploadSourceMock.mockResolvedValue(undefined);
    queueGenerationMock.mockResolvedValue(unlockedState("queued"));
    await enterMemorial(unlockedState("unlocked", true));

    const input = screen.getByLabelText("メモリアル用の画像を選択");
    expect(input).toBeEnabled();
    expect(screen.getByRole("button", { name: "準備済みの画像で生成を続ける" })).toBeVisible();

    const source = new File([Uint8Array.of(1, 2, 3)], "replacement.png", {
      type: "image/png",
    });
    selectImage(source);
    expect(
      screen.queryByRole("button", { name: "準備済みの画像で生成を続ける" }),
    ).not.toBeInTheDocument();
    confirmGeneration();

    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(1));
    expect(prepareUploadMock).toHaveBeenCalledWith(
      source,
      1,
      "csrf-token",
      expect.stringMatching(/^memorial-/),
    );
  });

  it("can discard a failed local upload attempt and select the image again", async () => {
    prepareUploadMock.mockRejectedValue(new Error("upload reservation unavailable"));
    await enterMemorial(unlockedState());

    const source = new File([Uint8Array.of(1)], "first.png", { type: "image/png" });
    const input = selectImage(source);
    expect(await screen.findByRole("img", { name: "選択した画像のプレビュー" })).toHaveAttribute(
      "src",
      "data:image/png;base64,AQ==",
    );
    confirmGeneration();

    fireEvent.click(await screen.findByRole("button", { name: "画像を選び直す" }));
    expect(input).toBeEnabled();
    expect(input).toHaveValue("");
    expect(screen.getByText("画像を選択")).toBeVisible();
    expect(screen.getByRole("button", { name: "生成前の確認に進む" })).toBeDisabled();
    expect(screen.queryByRole("img", { name: "選択した画像のプレビュー" })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { files: [source] } });
    expect(screen.getByText(/first\.png/u)).toBeVisible();
    expect(screen.getByRole("button", { name: "生成前の確認に進む" })).toBeEnabled();
  });

  it("discards a stale local attempt only when the observed cycle advances", async () => {
    const initialState = unlockedState();
    const nextState = { ...unlockedState(), cycle: 2, resetCount: 1 };
    prepareUploadMock.mockRejectedValue(
      new RecordsApiError(
        409,
        "MEMORIAL_STATE_CONFLICT",
        "状態が更新されました。",
        "request-cycle-conflict",
      ),
    );
    const { client } = await enterMemorial(initialState);
    getStateMock.mockReset();
    getStateMock.mockResolvedValueOnce(initialState).mockResolvedValue(nextState);

    const source = new File([Uint8Array.of(1)], "same.png", { type: "image/png" });
    const input = selectImage(source);

    confirmGeneration();

    expect(await screen.findByRole("button", { name: "生成準備を再試行" })).toBeVisible();
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));
    expect(input).toHaveValue(String.raw`C:\fakepath\same.png`);
    expect(screen.getByText(/same\.png/u)).toBeVisible();

    await act(async () => client.invalidateQueries({ queryKey: ["memorial"], exact: true }));
    expect(await screen.findByText("2回目")).toBeVisible();
    await waitFor(() => expect(input).toBeEnabled());
    expect(input).toHaveValue("");
    expect(screen.getByText("画像を選択")).toBeVisible();
    expect(screen.queryByRole("button", { name: "生成準備を再試行" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("progressbar", { name: "メモリアル生成の進捗" }),
    ).not.toBeInTheDocument();

    fireEvent.change(input, { target: { files: [source] } });
    expect(screen.getByText(/same\.png/u)).toBeVisible();
    expect(screen.getByRole("button", { name: "生成前の確認に進む" })).toBeEnabled();
  });

  it("does not restore an upload attempt after the cached cycle advances", async () => {
    const initialState = unlockedState();
    const nextState = { ...unlockedState(), cycle: 2, resetCount: 1 };
    const pendingUpload = Promise.withResolvers<void>();
    prepareUploadMock.mockResolvedValue(uploadTicket());
    uploadSourceMock.mockReturnValue(pendingUpload.promise);
    queueGenerationMock.mockResolvedValue(unlockedState("queued"));
    const { client } = await enterMemorial(initialState);

    const source = new File([Uint8Array.of(1)], "in-flight.png", { type: "image/png" });
    const input = selectImage(source);
    confirmGeneration();
    await waitFor(() => expect(uploadSourceMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      client.setQueryData(["memorial"], nextState);
      pendingUpload.resolve(undefined);
      await pendingUpload.promise;
    });

    expect(await screen.findByText("2回目")).toBeVisible();
    await waitFor(() => expect(input).toBeEnabled());
    expect(queueGenerationMock).not.toHaveBeenCalled();
    expect(input).toHaveValue("");
    expect(screen.getByText("画像を選択")).toBeVisible();
    expect(screen.queryByRole("button", { name: /再試行/u })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not continue an upload after the same cycle becomes ready", async () => {
    getMemoryMock.mockResolvedValue(memory(1));
    const pendingUpload = Promise.withResolvers<void>();
    prepareUploadMock.mockResolvedValue(uploadTicket());
    uploadSourceMock.mockReturnValue(pendingUpload.promise);
    queueGenerationMock.mockResolvedValue(unlockedState("queued"));
    const { client } = await enterMemorial(unlockedState());

    const source = new File([Uint8Array.of(1)], "in-flight.png", { type: "image/png" });
    selectImage(source);
    confirmGeneration();
    await waitFor(() => expect(uploadSourceMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      client.setQueryData(["memorial"], sameCycleReadyState());
      pendingUpload.resolve(undefined);
      await pendingUpload.promise;
    });

    expect(await screen.findByText("メモリアルが完成しました")).toBeVisible();
    expect(queueGenerationMock).not.toHaveBeenCalled();
    expect(screen.queryByText("画像を一時保管しています")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not apply a generation response after the cached cycle advances", async () => {
    const pendingQueue = Promise.withResolvers<MemorialStateResponse>();
    prepareUploadMock.mockResolvedValue(uploadTicket());
    uploadSourceMock.mockResolvedValue(undefined);
    queueGenerationMock.mockReturnValue(pendingQueue.promise);
    const { client } = await enterMemorial(unlockedState());

    const source = new File([Uint8Array.of(1)], "queued.png", { type: "image/png" });
    selectImage(source);
    confirmGeneration();
    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(1));

    const nextState = { ...unlockedState(), cycle: 2, resetCount: 1 };
    await act(async () => {
      client.setQueryData(["memorial"], nextState);
      pendingQueue.resolve(unlockedState("queued"));
      await pendingQueue.promise;
    });

    expect(await screen.findByText("2回目")).toBeVisible();
    expect(screen.queryByText("メモリアル生成を受け付けました")).not.toBeInTheDocument();
    expect(client.getQueryData<MemorialStateResponse>(["memorial"])).toEqual(nextState);
  });

  it("cancels an older state refresh before applying a generation response", async () => {
    const initialState = unlockedState();
    const staleRefresh = Promise.withResolvers<MemorialStateResponse>();
    prepareUploadMock.mockResolvedValue(uploadTicket());
    uploadSourceMock.mockResolvedValue(undefined);
    queueGenerationMock.mockResolvedValue(unlockedState("queued"));
    const { client } = await enterMemorial(initialState);

    getStateMock.mockReset();
    getStateMock.mockReturnValue(staleRefresh.promise);
    const refresh = client.invalidateQueries({ queryKey: ["memorial"], exact: true });
    await waitFor(() => expect(getStateMock).toHaveBeenCalledTimes(1));

    const source = new File([Uint8Array.of(1)], "queued.png", { type: "image/png" });
    selectImage(source);
    confirmGeneration();

    await waitFor(() =>
      expect(client.getQueryData<MemorialStateResponse>(["memorial"])?.state).toBe("queued"),
    );
    await act(async () => {
      staleRefresh.resolve(initialState);
      await staleRefresh.promise;
      await refresh;
    });

    expect(client.getQueryData<MemorialStateResponse>(["memorial"])?.state).toBe("queued");
  });

  it("clears the picker after a dropped image replaces its selection", async () => {
    await enterMemorial(unlockedState());

    const dropZone = screen.getByRole("button", { name: /画像を選択/u });
    const picked = new File([Uint8Array.of(1)], "picked.png", { type: "image/png" });
    const input = selectImage(picked);
    expect(await screen.findByRole("img", { name: "選択した画像のプレビュー" })).toHaveAttribute(
      "src",
      "data:image/png;base64,AQ==",
    );

    const dropped = new File([Uint8Array.of(1, 2, 3)], "dropped.webp", {
      type: "image/webp",
    });
    fireEvent.dragEnter(dropZone);
    expect(dropZone).toHaveAttribute("data-dragging", "true");
    fireEvent.drop(dropZone, { dataTransfer: { files: [dropped] } });

    expect(dropZone).toHaveAttribute("data-dragging", "false");
    expect(input).toHaveValue("");
    expect(screen.getByText(/dropped\.webp/u)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "選択した画像のプレビュー" })).toHaveAttribute(
        "src",
        "data:image/webp;base64,AQID",
      ),
    );

    fireEvent.change(input, { target: { files: [picked] } });
    expect(screen.getByText(/picked\.png/u)).toBeVisible();
    expect(screen.getByRole("button", { name: "生成前の確認に進む" })).toBeEnabled();
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "選択した画像のプレビュー" })).toHaveAttribute(
        "src",
        "data:image/png;base64,AQ==",
      ),
    );
  });

  it("offers a failed generation retry without preparing another upload", async () => {
    queueGenerationMock.mockResolvedValue(unlockedState("queued"));
    await enterMemorial(unlockedState("failed"));

    expect(screen.getByLabelText("メモリアル用の画像を選択")).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "前回の生成を再開" }));

    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(1));
    expect(queueGenerationMock).toHaveBeenCalledWith(
      1,
      "GENERATE MEMORIAL",
      "csrf-token",
      expect.stringMatching(/^memorial-/),
    );
    expect(prepareUploadMock).not.toHaveBeenCalled();
    expect(uploadSourceMock).not.toHaveBeenCalled();
  });

  it("only offers the retained upload attempt after its generation response is lost", async () => {
    prepareUploadMock.mockResolvedValue(uploadTicket());
    uploadSourceMock.mockResolvedValue(undefined);
    queueGenerationMock.mockRejectedValue(new Error("response lost"));
    await enterMemorial(unlockedState("failed"));

    const source = new File([Uint8Array.of(1, 2, 3)], "memory.png", { type: "image/png" });
    selectImage(source);
    confirmGeneration();

    const retainedRetry = await screen.findByRole("button", { name: "生成受付を再試行" });
    expect(screen.queryByRole("button", { name: "前回の生成を再開" })).not.toBeInTheDocument();
    const firstKey = queueGenerationMock.mock.calls[0]?.[3];
    expect(firstKey).toEqual(expect.any(String));

    fireEvent.click(retainedRetry);

    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(2));
    expect(queueGenerationMock.mock.calls[1]?.[3]).toBe(firstKey);
    expect(screen.queryByRole("button", { name: "前回の生成を再開" })).not.toBeInTheDocument();
  });

  it.each(["success", "error"] as const)(
    "ignores a stale retry %s after the same cycle becomes ready",
    async (outcome) => {
      const pendingRetry = Promise.withResolvers<MemorialStateResponse>();
      getMemoryMock.mockResolvedValue(memory(1));
      queueGenerationMock.mockReturnValue(pendingRetry.promise);
      const { client } = await enterMemorial(unlockedState("failed"));

      fireEvent.click(screen.getByRole("button", { name: "前回の生成を再開" }));
      await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(1));

      const progressed = sameCycleReadyState();
      await act(async () => {
        client.setQueryData(["memorial"], progressed);
        if (outcome === "success") pendingRetry.resolve(unlockedState("queued"));
        else pendingRetry.reject(new Error("stale retry failed"));
        await pendingRetry.promise.catch(() => undefined);
      });

      expect(await screen.findByText("メモリアルが完成しました")).toBeVisible();
      expect(client.getQueryData<MemorialStateResponse>(["memorial"])).toEqual(progressed);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  it("reuses a recovery key after response loss until the cycle or state changes", async () => {
    queueGenerationMock.mockRejectedValue(new Error("response lost"));
    const { client } = await enterMemorial(unlockedState("failed"));

    const failedRetry = screen.getByRole("button", { name: "前回の生成を再開" });
    fireEvent.click(failedRetry);
    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(failedRetry).toBeEnabled());
    const firstKey = queueGenerationMock.mock.calls[0]?.[3];

    fireEvent.click(failedRetry);
    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(failedRetry).toBeEnabled());
    expect(queueGenerationMock.mock.calls[1]?.[3]).toBe(firstKey);

    await act(async () => client.setQueryData(["memorial"], unlockedState("unlocked", true)));
    expect(client.getQueryData<MemorialStateResponse>(["memorial"])?.state).toBe("unlocked");
    fireEvent.click(await screen.findByRole("button", { name: "準備済みの画像で生成を続ける" }));
    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(3));
    const secondKey = queueGenerationMock.mock.calls[2]?.[3];
    expect(secondKey).not.toBe(firstKey);

    await act(async () =>
      client.setQueryData(["memorial"], {
        ...unlockedState("unlocked", true),
        cycle: 2,
        resetCount: 1,
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "準備済みの画像で生成を続ける" }));
    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(4));
    expect(queueGenerationMock.mock.calls[3]?.[3]).not.toBe(secondKey);
  });

  it("keeps a safe resend with the original key after a failed queue send is polled as queued", async () => {
    prepareUploadMock.mockResolvedValue(uploadTicket());
    uploadSourceMock.mockResolvedValue(undefined);
    queueGenerationMock.mockRejectedValueOnce(
      new RecordsApiError(503, "MEMORIAL_QUEUE_UNAVAILABLE", "queue unavailable", "request-queue"),
    );
    const { client } = await enterMemorial(unlockedState());
    selectImage(new File([Uint8Array.of(1, 2, 3)], "memory.png", { type: "image/png" }));
    confirmGeneration();
    expect(await screen.findByRole("button", { name: "生成受付を再試行" })).toBeEnabled();
    const originalKey = queueGenerationMock.mock.calls[0]?.[3];

    getStateMock.mockResolvedValue(unlockedState("queued"));
    await act(async () => client.refetchQueries({ queryKey: ["memorial"], exact: true }));
    const resend = await screen.findByRole("button", { name: "生成受付を再送" });
    expect(resend).toBeEnabled();
    expect(queueGenerationMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "親愛度をリセット" })).not.toBeInTheDocument();

    queueGenerationMock.mockResolvedValueOnce(unlockedState("generating"));
    fireEvent.click(resend);
    expect(await screen.findByText("ふたりの思い出をつくっています")).toBeVisible();
    expect(queueGenerationMock).toHaveBeenLastCalledWith(
      1,
      "GENERATE MEMORIAL",
      "csrf-token",
      originalKey,
    );
    expect(prepareUploadMock).toHaveBeenCalledTimes(1);
    expect(uploadSourceMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "生成受付を再送" })).not.toBeInTheDocument();
  });

  it("resends queued work after reload, preserving its key across transport failure", async () => {
    queueGenerationMock
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce(unlockedState("queued"));
    await enterMemorial(unlockedState("queued"));
    expect(queueGenerationMock).not.toHaveBeenCalled();

    const resend = screen.getByRole("button", { name: "生成受付を再送" });
    fireEvent.click(resend);
    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(resend).toBeEnabled());
    const firstKey = queueGenerationMock.mock.calls[0]?.[3];
    fireEvent.click(resend);
    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(2));
    expect(queueGenerationMock.mock.calls[1]?.[3]).toBe(firstKey);
    expect(prepareUploadMock).not.toHaveBeenCalled();
    expect(uploadSourceMock).not.toHaveBeenCalled();
    expect(resetMock).not.toHaveBeenCalled();
  });

  it("ignores an outstanding queued resend after the cycle advances", async () => {
    const pending = Promise.withResolvers<MemorialStateResponse>();
    queueGenerationMock.mockReturnValue(pending.promise);
    const { client } = await enterMemorial(unlockedState("queued"));
    fireEvent.click(screen.getByRole("button", { name: "生成受付を再送" }));
    await waitFor(() => expect(queueGenerationMock).toHaveBeenCalledTimes(1));
    await act(async () => {
      client.setQueryData(["memorial"], lockedState(2));
      pending.resolve(unlockedState("queued"));
      await pending.promise;
    });
    expect(client.getQueryData<MemorialStateResponse>(["memorial"])).toEqual(lockedState(2));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "生成受付を再送" })).not.toBeInTheDocument(),
    );
  });

  it.each([
    ["unlocked", false, false],
    ["unlocked", true, false],
    ["unlocked", false, true],
    ["unlocked", true, true],
    ["failed", false, false],
    ["failed", true, false],
    ["failed", false, true],
    ["failed", true, true],
  ] as const)(
    "disables reset in %s with uploadReady=%s and older memories=%s",
    async (state, uploadReady, hasHistory) => {
      getMemoryMock.mockResolvedValue(memory(1));
      await enterMemorial({
        ...unlockedState(state, uploadReady),
        ...(hasHistory
          ? {
              cycle: 2,
              resetCount: 1,
              latestReadyCycle: 1,
              memories: [MEMORY_SUMMARIES[0]!],
            }
          : {}),
      });

      const resetButton = screen.getByRole("button", { name: "親愛度をリセット" });
      expect(resetButton).toBeVisible();
      expect(resetButton).toBeDisabled();
      fireEvent.click(resetButton);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(resetMock).not.toHaveBeenCalled();
    },
  );

  it("requires the reset warning and acknowledges success before returning to the next cycle", async () => {
    getMemoryMock.mockResolvedValue(memory(1));
    const { client } = await enterMemorial(unlockedState());
    const invalidateQueries = vi.spyOn(client, "invalidateQueries");
    resetMock.mockResolvedValue(resetLockedState());

    const resetButton = screen.getByRole("button", { name: "親愛度をリセット" });
    expect(resetButton).toBeDisabled();
    await act(async () => client.setQueryData(["memorial"], sameCycleReadyState()));
    await waitFor(() => expect(resetButton).toBeEnabled());
    expect(screen.getByRole("heading", { name: "新しい思い出をはじめる" })).toBeVisible();
    expect(
      screen.getByText("3人の親愛度を500点に戻します。これまでの思い出は残ります。"),
    ).toBeVisible();
    resetButton.focus();
    fireEvent.click(resetButton);
    const dialog = screen.getByRole("dialog", { name: "親愛度をリセットしますか？" });
    expect(dialog).toHaveTextContent("3人の親愛度をすべて500点に戻します。");
    expect(within(dialog).getByText(/もう一度誰かとの親愛度を1,000点/)).toBeVisible();
    expect(dialog).toHaveTextContent("これまでの思い出は残ります。");
    fireEvent.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    expect(resetButton).toHaveFocus();
    expect(resetMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("dialog", { name: "親愛度をリセットしました" }),
    ).not.toBeInTheDocument();

    fireEvent.click(resetButton);
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "親愛度をリセットしますか？" })).getByRole(
        "button",
        { name: "500点にリセット" },
      ),
    );

    const completed = await screen.findByRole("dialog", { name: "親愛度をリセットしました" });
    expect(completed).toHaveAccessibleDescription("3人の親愛度が500点に戻りました。");
    const close = within(completed).getByRole("button", { name: "閉じる" });
    expect(close).toHaveFocus();
    expect(resetMock).toHaveBeenCalledTimes(1);
    expect(resetMock).toHaveBeenCalledWith(
      1,
      "RESET AFFECTION",
      "csrf-token",
      expect.stringMatching(/^memorial-/),
    );
    fireEvent.click(close);
    expect(completed).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "メモリアルロビー" })).toHaveFocus();
    expect(
      await screen.findByRole("heading", {
        name: "2回目の解放条件",
      }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "アロナからの手紙" })).toBeVisible();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["affection-rankings"] });
    expect(screen.queryByLabelText("メモリアル用の画像を選択")).not.toBeInTheDocument();
  });

  it("applies a successful reset after a same-cycle state refresh", async () => {
    const pendingReset = Promise.withResolvers<MemorialStateResponse>();
    resetMock.mockReturnValue(pendingReset.promise);
    getMemoryMock.mockResolvedValue(memory(2));
    const { client } = await enterMemorial({ ...readyState(), memories: [MEMORY_SUMMARIES[1]!] });
    const invalidateQueries = vi.spyOn(client, "invalidateQueries");

    confirmReset();
    await waitFor(() => expect(resetMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "親愛度をリセット" })).toBeDisabled();
    expect(
      screen.queryByRole("dialog", { name: "親愛度をリセットしました" }),
    ).not.toBeInTheDocument();

    const next = { ...lockedState(3), latestReadyCycle: 2, memories: MEMORY_SUMMARIES };
    await act(async () => {
      client.setQueryData(["memorial"], readyState());
      pendingReset.resolve(next);
      await pendingReset.promise;
    });

    expect(
      await screen.findByRole("heading", {
        name: "3回目の解放条件",
      }),
    ).toBeVisible();
    expect(client.getQueryData<MemorialStateResponse>(["memorial"])).toEqual(next);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["affection-rankings"] });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not restore private cache when a reset POST finishes after session cleanup", async () => {
    const pendingReset = Promise.withResolvers<MemorialStateResponse>();
    resetMock.mockReturnValue(pendingReset.promise);
    getMemoryMock.mockResolvedValue(memory(2));
    const { client, unmount } = await enterMemorial(readyState());
    confirmReset();
    await waitFor(() => expect(resetMock).toHaveBeenCalledOnce());
    const mutation = client.getMutationCache().getAll()[0]!;
    const submittedKey = resetMock.mock.calls[0]?.[3];

    await act(async () => {
      await client.cancelQueries({ queryKey: ["memorial"] });
      client.removeQueries({ queryKey: ["memorial"] });
      unmount();
    });
    expect(client.getQueryCache().find({ queryKey: ["memorial"], exact: true })).toBeUndefined();
    expect(mutation.state.status).toBe("pending");

    await act(async () => {
      pendingReset.resolve({ ...lockedState(3), latestReadyCycle: 2, memories: MEMORY_SUMMARIES });
      await pendingReset.promise;
    });
    await waitFor(() => expect(mutation.state.status).toBe("success"));
    expect(client.getQueryCache().find({ queryKey: ["memorial"], exact: true })).toBeUndefined();
    expect(client.getQueryData(["memorial"])).toBeUndefined();
    expect(resetMock).toHaveBeenCalledOnce();
    expect(resetMock).toHaveBeenCalledWith(2, "RESET AFFECTION", "csrf-token", submittedKey);
  });

  it("keeps the reset warning open across a same-cycle ready refetch", async () => {
    getMemoryMock.mockResolvedValue(memory(2));
    const initial = { ...readyState(), memories: [MEMORY_SUMMARIES[1]!] };
    const { client } = await enterMemorial(initial);

    expect(await screen.findByRole("img", { name: "プラナとのメモリアルロビー" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "親愛度をリセット" }));
    expect(screen.getByRole("dialog", { name: "親愛度をリセットしますか？" })).toBeVisible();

    await act(async () => client.setQueryData(["memorial"], readyState()));

    expect(screen.getByRole("dialog", { name: "親愛度をリセットしますか？" })).toBeVisible();
  });

  it("does not submit an open reset confirmation after cached readiness changes", async () => {
    getMemoryMock.mockResolvedValue(memory(1));
    const { client } = await enterMemorial(sameCycleReadyState());
    fireEvent.click(screen.getByRole("button", { name: "親愛度をリセット" }));
    const confirm = within(
      screen.getByRole("dialog", { name: "親愛度をリセットしますか？" }),
    ).getByRole("button", { name: "500点にリセット" });

    await act(async () => {
      client.setQueryData(["memorial"], unlockedState("failed"));
      fireEvent.click(confirm);
    });

    expect(resetMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "親愛度をリセット" })).toBeDisabled();
  });

  it("ignores a stale reset error after the cached cycle advances", async () => {
    const pendingReset = Promise.withResolvers<MemorialStateResponse>();
    resetMock.mockReturnValue(pendingReset.promise);
    getMemoryMock.mockResolvedValue(memory(1));
    const { client } = await enterMemorial(sameCycleReadyState());

    confirmReset();
    await waitFor(() => expect(resetMock).toHaveBeenCalledTimes(1));

    const progressed = resetLockedState();
    await act(async () => {
      client.setQueryData(["memorial"], progressed);
      pendingReset.reject(new Error("stale reset failed"));
      await pendingReset.promise.catch(() => undefined);
    });

    expect(
      await screen.findByRole("heading", {
        name: "2回目の解放条件",
      }),
    ).toBeVisible();
    expect(client.getQueryData<MemorialStateResponse>(["memorial"])).toEqual(progressed);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reuses the reset key after response loss until the cycle changes", async () => {
    resetMock.mockRejectedValue(new Error("response lost"));
    getMemoryMock.mockImplementation((summary) => Promise.resolve(memory(summary.cycle as 1 | 2)));
    const { client } = await enterMemorial(sameCycleReadyState());

    confirmReset();
    await waitFor(() => expect(resetMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "親愛度をリセット" })).toBeEnabled(),
    );
    expect(
      screen.queryByRole("dialog", { name: "親愛度をリセットしました" }),
    ).not.toBeInTheDocument();
    const firstKey = resetMock.mock.calls[0]?.[3];
    expect(firstKey).toEqual(expect.any(String));

    confirmReset();
    await waitFor(() => expect(resetMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "親愛度をリセット" })).toBeEnabled(),
    );
    expect(resetMock.mock.calls[1]?.[3]).toBe(firstKey);

    await act(async () => client.setQueryData(["memorial"], readyState()));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    confirmReset();
    await waitFor(() => expect(resetMock).toHaveBeenCalledTimes(3));
    expect(resetMock.mock.calls[2]?.[3]).not.toBe(firstKey);
  });

  it("plays the entry transition when a reset owner revisits the archive-only lobby", async () => {
    vi.useFakeTimers();
    getMemoryMock.mockResolvedValue(memory(1));
    renderMemorial(resetLockedState());

    expect(screen.getByLabelText("メモリアルロビーへログインしています")).toBeVisible();
    await finishEntry();

    expect(
      screen.getByRole("heading", {
        name: "2回目の解放条件",
      }),
    ).toBeVisible();
    expect(screen.getByText(/誰か1人との親愛度が再び/u)).toBeVisible();
    expect(screen.getByRole("heading", { name: "アロナからの手紙" })).toBeVisible();
    expect(screen.queryByLabelText("メモリアル用の画像を選択")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "親愛度をリセット" })).not.toBeInTheDocument();
  });

  it("loads the latest ready memory and switches owner-only history on request", async () => {
    vi.when(getMemoryMock, { onUnmatched: "throw" })
      .calledWith(MEMORY_SUMMARIES[0]!, expect.any(AbortSignal))
      .thenResolve(memory(1))
      .calledWith(MEMORY_SUMMARIES[1]!, expect.any(AbortSignal))
      .thenResolve(memory(2));
    await enterMemorial(readyState());

    expect(await screen.findByRole("heading", { name: "メモリアルロビー" })).toBeVisible();
    expect(screen.getByText("メモリアルが完成しました")).toBeInTheDocument();
    const latestImage = await screen.findByRole("img", { name: "プラナとのメモリアルロビー" });
    expect(latestImage).toHaveAttribute("width", "1920");
    expect(latestImage).toHaveAttribute("height", "1080");
    expect(latestImage).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(screen.queryByText(/1920\s*×\s*1080/u)).not.toBeInTheDocument();
    expect(screen.getByText("プラナとの思い出です。")).toBeVisible();
    const history = screen.getByRole("navigation", { name: "メモリアル履歴" });
    expect(within(history).getAllByRole("listitem")).toHaveLength(2);
    expect(history.querySelector('[aria-current="true"]')).toHaveTextContent("2回目プラナ");
    const older = within(history).getByRole("button", { name: /^1回目.*アロナ/u });
    older.focus();
    expect(getMemoryMock).toHaveBeenCalledTimes(1);
    fireEvent.click(older);
    expect(await screen.findByRole("img", { name: "アロナとのメモリアルロビー" })).toBeVisible();
    expect(getMemoryMock).toHaveBeenNthCalledWith(1, MEMORY_SUMMARIES[1], expect.any(AbortSignal));
    expect(getMemoryMock).toHaveBeenNthCalledWith(2, MEMORY_SUMMARIES[0], expect.any(AbortSignal));
    expect(history.querySelector('[aria-current="true"]')).toHaveTextContent("1回目アロナ");
    expect(screen.getByRole("region", { name: "1回目、アロナとの思い出" })).toHaveFocus();
    fireEvent.click(within(history).getByRole("button", { name: "最新へ" }));
    expect(await screen.findByRole("img", { name: "プラナとのメモリアルロビー" })).toBeVisible();
    expect(history.querySelector('[aria-current="true"]')).toHaveTextContent("2回目プラナ");
  });

  it("finds an older cycle across 30 summaries without reading unselected letters", async ({
    onTestFinished,
  }) => {
    // jsdom lacks these DOM methods. The browser test exercises native focus and scrolling.
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
      Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.removeAttribute("open");
      },
    });
    const memories = Array.from({ length: 30 }, (_, index) => ({
      ...MEMORY_SUMMARIES[index % 2]!,
      cycle: index + 1,
      generatedAt: new Date(Date.UTC(2025, 11, 31 + index * 6, 16)).toISOString(),
    }));
    const latest = memories.at(-1)!;
    getMemoryMock.mockImplementation((summary) =>
      Promise.resolve({ ...memory(summary.cycle === 1 ? 1 : 2), ...summary }),
    );
    await enterMemorial({
      ...readyState(),
      memories,
      cycle: 30,
      resetCount: 29,
      latestReadyCycle: 30,
      unlockedAt: latest.unlockedAt,
    });
    const open = screen.getByRole("button", { name: /一覧から探す.*30件/u });
    fireEvent.click(open);
    const list = within(screen.getByRole("dialog", { name: "これまでの思い出" }));
    const rows = within(list.getByRole("list")).getAllByRole("button");
    expect(rows).toHaveLength(30);
    rows[0]!.focus();
    fireEvent.keyDown(rows[0]!, { key: "End" });
    expect(rows[29]).toHaveFocus();
    fireEvent.keyDown(rows[29]!, { key: "ArrowUp" });
    expect(rows[28]).toHaveFocus();
    fireEvent.keyDown(rows[28]!, { key: "Home" });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(rows[1]).toHaveFocus();
    fireEvent.click(list.getByRole("button", { name: "古い順にする" }));
    expect(within(list.getByRole("list")).getAllByRole("button")[0]).toHaveTextContent(
      "1回目アロナ",
    );
    fireEvent.change(list.getByLabelText("完成年月"), { target: { value: "2026年1月" } });
    fireEvent.change(list.getByLabelText("相手"), { target: { value: "participant-b" } });
    fireEvent.change(list.getByLabelText("回数"), { target: { value: "１" } });
    expect(list.getByText("条件に合う思い出はありません。")).toBeVisible();
    expect(list.getByRole("button", { name: "新しい順にする" })).toBeDisabled();
    fireEvent.keyDown(list.getByLabelText("回数"), { key: "Enter" });
    expect(list.getByLabelText("回数")).toBeVisible();
    fireEvent.change(list.getByLabelText("相手"), { target: { value: "participant-a" } });
    expect(list.getAllByRole("listitem")).toHaveLength(1);
    expect(getMemoryMock).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(list.getByLabelText("回数"), { key: "Enter", isComposing: true });
    expect(list.getByRole("button", { name: /^1回目.*アロナ/u })).toBeVisible();
    fireEvent.keyDown(list.getByLabelText("回数"), { key: "Enter" });
    await waitFor(() => expect(getMemoryMock).toHaveBeenCalledTimes(2));
    expect(getMemoryMock).toHaveBeenLastCalledWith(memories[0], expect.any(AbortSignal));
    expect(screen.getByRole("region", { name: "1回目、アロナとの思い出" })).toHaveFocus();
    fireEvent.click(open);
    const reopened = within(screen.getByRole("dialog", { name: "これまでの思い出" }));
    expect(reopened.getByLabelText("回数")).toHaveValue("１");
    expect(reopened.getByRole("button", { name: /^1回目.*表示中/u })).toHaveAttribute(
      "aria-current",
      "true",
    );
    fireEvent.click(reopened.getByRole("button", { name: "条件をクリア" }));
    expect(reopened.getAllByRole("listitem")).toHaveLength(30);
    expect(getMemoryMock).toHaveBeenCalledTimes(2);
  });

  it("refreshes an owner's selected image URL before downloading without regenerating", async () => {
    getMemoryMock.mockResolvedValueOnce(memory(2));
    const refresh = Promise.withResolvers<MemoryResponse>();
    getMemoryMock.mockReturnValueOnce(refresh.promise);
    const downloads: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push(this);
    });
    await enterMemorial(readyState());
    const save = await screen.findByRole("button", { name: "記念画像を保存" });
    expect(screen.queryByText("ロゴと達成日入りのPNGです。")).not.toBeInTheDocument();
    fireEvent.click(save);
    expect(screen.getByRole("button", { name: "保存を準備しています" })).toBeDisabled();
    const fresh = {
      ...memory(2),
      image: { ...memory(2).image, url: "https://records.example.invalid/fresh.png" },
    };
    await act(async () => refresh.resolve(fresh));

    expect(downloads).toHaveLength(1);
    expect(downloads[0]).toHaveAttribute("href", fresh.image.url);
    expect(downloads[0]).toHaveAttribute("download", "the-shittim-chest-memorial-2.png");
    expect(downloads[0]).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(downloads[0]?.isConnected).toBe(false);
    expect(screen.getByRole("button", { name: "記念画像を保存" })).toBeEnabled();
    expect(getMemoryMock).toHaveBeenCalledTimes(2);
    expect(queueGenerationMock).not.toHaveBeenCalled();
    expect(resetMock).not.toHaveBeenCalled();
  });

  it("keeps the gallery usable after a failed download and retries with a new URL", async () => {
    getMemoryMock.mockResolvedValueOnce(memory(2)).mockRejectedValueOnce(new Error("network"));
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    await enterMemorial(readyState());
    fireEvent.click(await screen.findByRole("button", { name: "記念画像を保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("通信状態を確認して");
    expect(click).not.toHaveBeenCalled();
    expect(screen.getByText("プラナとの思い出です。")).toBeVisible();
    getMemoryMock.mockResolvedValueOnce(memory(2));
    fireEvent.click(screen.getByRole("button", { name: "記念画像を保存" }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("switches from an older memory to the newly completed cycle", async () => {
    const generatingCycleTwo: MemorialStateResponse = {
      ...unlockedState("generating"),
      cycle: 2,
      resetCount: 1,
      unlockedParticipant: "participant-b",
      latestReadyCycle: 1,
      memories: [MEMORY_SUMMARIES[0]!],
    };
    getMemoryMock.mockImplementation((summary) => Promise.resolve(memory(summary.cycle as 1 | 2)));
    const { client } = await enterMemorial(generatingCycleTwo);
    expect(getMemoryMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("これまでの思い出"));

    expect(await screen.findByRole("img", { name: "アロナとのメモリアルロビー" })).toBeVisible();
    await act(async () => client.setQueryData(["memorial"], readyState()));

    expect(await screen.findByRole("img", { name: "プラナとのメモリアルロビー" })).toBeVisible();
    expect(getMemoryMock).toHaveBeenNthCalledWith(1, MEMORY_SUMMARIES[0], expect.any(AbortSignal));
    expect(getMemoryMock).toHaveBeenNthCalledWith(2, MEMORY_SUMMARIES[1], expect.any(AbortSignal));
  });

  it("shows a history-level error and retries only that memory", async () => {
    getMemoryMock
      .mockRejectedValueOnce(
        new RecordsApiError(
          503,
          "MEMORIAL_MEMORY_UNAVAILABLE",
          "思い出を読み込めませんでした。",
          "request-memory",
        ),
      )
      .mockResolvedValueOnce(memory(2));
    await enterMemorial(readyState());

    const retry = await screen.findByRole("button", { name: "もう一度読み込む" });
    expect(screen.getByRole("alert")).toHaveTextContent("思い出を読み込めませんでした。");
    expect(screen.getByRole("heading", { name: "プラナからの手紙" })).toBeVisible();
    fireEvent.click(retry);

    expect(await screen.findByRole("img", { name: "プラナとのメモリアルロビー" })).toBeVisible();
    expect(getMemoryMock).toHaveBeenCalledTimes(2);
    expect(getStateMock).not.toHaveBeenCalled();
  });

  it.each(["same", "fresh"] as const)(
    "reloads a failed image through a fresh memory GET even with a %s URL",
    async (urlKind) => {
      getMemoryMock.mockResolvedValue(memory(2));
      await enterMemorial(readyState());
      const failedImage = await screen.findByRole("img", { name: "プラナとのメモリアルロビー" });
      fireEvent.error(failedImage);
      const retry = screen.getByRole("button", { name: "画像を再取得" });
      expect(screen.getByRole("alert")).toHaveTextContent("画像を読み込めませんでした");
      expect(screen.getByText("プラナとの思い出です。")).toBeVisible();
      const pending = Promise.withResolvers<MemoryResponse>();
      getMemoryMock.mockReturnValueOnce(pending.promise);
      fireEvent.click(retry);
      expect(await screen.findByRole("button", { name: "画像を再取得しています" })).toBeDisabled();
      const nextMemory = memory(2);
      const next =
        urlKind === "fresh"
          ? {
              ...nextMemory,
              image: { ...nextMemory.image, url: `${nextMemory.image.url}?renewed=1` },
            }
          : nextMemory;
      await act(async () => pending.resolve(next));

      await waitFor(() =>
        expect(screen.getByRole("img", { name: "プラナとのメモリアルロビー" })).toHaveAttribute(
          "src",
          next.image.url,
        ),
      );
      const retriedImage = screen.getByRole("img", { name: "プラナとのメモリアルロビー" });
      expect(retriedImage).not.toBe(failedImage);
      expect(getMemoryMock).toHaveBeenCalledTimes(2);
      expect(getStateMock).not.toHaveBeenCalled();
      expect(queueGenerationMock).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  it("does not leak image errors or late retries into another history selection", async () => {
    getMemoryMock.mockImplementation((summary) => Promise.resolve(memory(summary.cycle as 1 | 2)));
    await enterMemorial(readyState());
    fireEvent.error(await screen.findByRole("img", { name: "プラナとのメモリアルロビー" }));
    const pending = Promise.withResolvers<MemoryResponse>();
    getMemoryMock.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "画像を再取得" }));
    await waitFor(() => expect(getMemoryMock).toHaveBeenCalledTimes(2));
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "メモリアル履歴" })).getByRole("button", {
        name: /^1回目.*アロナ/u,
      }),
    );
    expect(await screen.findByRole("img", { name: "アロナとのメモリアルロビー" })).toBeVisible();
    await act(async () => pending.resolve(memory(2)));
    expect(screen.getByRole("img", { name: "アロナとのメモリアルロビー" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a memory API failure while renewing an image and can recover without generation", async () => {
    getMemoryMock
      .mockResolvedValueOnce(memory(2))
      .mockRejectedValueOnce(
        new RecordsApiError(
          503,
          "MEMORIAL_MEMORY_UNAVAILABLE",
          "思い出を読み込めませんでした。",
          "request-memory",
        ),
      )
      .mockResolvedValueOnce(memory(2));
    await enterMemorial(readyState());
    fireEvent.error(await screen.findByRole("img", { name: "プラナとのメモリアルロビー" }));
    fireEvent.click(screen.getByRole("button", { name: "画像を再取得" }));
    fireEvent.click(await screen.findByRole("button", { name: "もう一度読み込む" }));
    expect(await screen.findByRole("img", { name: "プラナとのメモリアルロビー" })).toBeVisible();
    expect(getMemoryMock).toHaveBeenCalledTimes(3);
    expect(queueGenerationMock).not.toHaveBeenCalled();
  });

  it("shows the state request error and recovers through its retry action", async () => {
    getStateMock
      .mockRejectedValueOnce(
        new RecordsApiError(
          503,
          "MEMORIAL_STATE_INVALID",
          "メモリアル状態を確認できませんでした。",
          "request-state",
        ),
      )
      .mockResolvedValueOnce(lockedState());
    renderMemorial();

    expect(
      await screen.findByRole("heading", { name: "メモリアルロビーを開けません" }),
    ).toBeVisible();
    expect(screen.getByText("メモリアル状態を確認できませんでした。")).toBeVisible();
    expect(screen.getByText("照会ID: request-state")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "もう一度試す" }));

    expect(
      await screen.findByRole("heading", { name: "メモリアルロビーは未解放です" }),
    ).toBeVisible();
    expect(getStateMock).toHaveBeenCalledTimes(2);
  });

  it("invalidates the session and removes Memorial data after a 401 response", async () => {
    const client = createClient();
    client.setQueryData(["records-session"], { authenticated: true });
    const invalidateQueries = vi.spyOn(client, "invalidateQueries");
    const removeQueries = vi.spyOn(client, "removeQueries");
    getStateMock.mockRejectedValue(
      new RecordsApiError(
        401,
        "AUTHENTICATION_REQUIRED",
        "ログインし直してください。",
        "request-auth",
      ),
    );

    renderMemorial(undefined, client);

    expect(
      await screen.findByRole("heading", { name: "メモリアルロビーを開けません" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["records-session"],
        exact: true,
      }),
    );
    await waitFor(() => expect(removeQueries).toHaveBeenCalledTimes(1));
    const predicate = removeQueries.mock.calls[0]?.[0]?.predicate;
    expect(predicate?.({ queryKey: ["memorial"] } as never)).toBe(true);
    expect(predicate?.({ queryKey: ["costs"] } as never)).toBe(true);
  });

  it("recovers authentication when a Memorial mutation reports an expired session", async () => {
    const client = createClient();
    client.setQueryData(["records-session"], { authenticated: true });
    const invalidateQueries = vi.spyOn(client, "invalidateQueries");
    const removeQueries = vi.spyOn(client, "removeQueries");
    prepareUploadMock.mockRejectedValue(
      new RecordsApiError(
        401,
        "AUTHENTICATION_REQUIRED",
        "ログインし直してください。",
        "request-mutation-auth",
      ),
    );
    await enterMemorial(unlockedState(), client);

    const source = new File([Uint8Array.of(1)], "memory.png", { type: "image/png" });
    selectImage(source);
    confirmGeneration();

    await waitFor(() =>
      expect(invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["records-session"],
        exact: true,
      }),
    );
    await waitFor(() => expect(removeQueries).toHaveBeenCalledTimes(1));
    const predicate = removeQueries.mock.calls[0]?.[0]?.predicate;
    expect(predicate?.({ queryKey: ["memorial"] } as never)).toBe(true);
  });
});
