import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { rankingsResponse, response } from "../test/recordsTestUtils";
import { getAdminPrompts, getAdminRevision, getAdminRevisions } from "./admin";
import { getAdminStatus } from "./adminStatus";
import { getAffectionRankings } from "./affectionRankings";
import { getCosts } from "./costs";
import { getRankings } from "./rankings";
import { getRequesterAffectionRankings } from "./requesterAffectionRankings";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Retryable GET cancellation", () => {
  it.each([
    ["prompts", (signal: AbortSignal) => getAdminPrompts(signal)],
    ["status", (signal: AbortSignal) => getAdminStatus(signal)],
    ["revisions", (signal: AbortSignal) => getAdminRevisions("next-page", signal)],
    ["revision", (signal: AbortSignal) => getAdminRevision(`r${"1".repeat(26)}`, signal)],
    ["rankings", getRankings],
    ["affection", (signal: AbortSignal) => getAffectionRankings(undefined, signal)],
    ["requesters", (signal: AbortSignal) => getRequesterAffectionRankings("next", signal)],
    ["costs", (signal: AbortSignal) => getCosts("week", signal)],
  ] as const)("passes cancellation to the %s request", async (_name, read) => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      expect(init?.signal).toBe(controller.signal);
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const request = read(controller.signal).catch((error: unknown) => error);
    controller.abort();
    expect(await request).toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not fetch after the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    for (const request of [
      getAdminPrompts(controller.signal),
      getRankings(controller.signal),
      getCosts("week", controller.signal),
      getAffectionRankings(undefined, controller.signal),
      getRequesterAffectionRankings("next", controller.signal),
    ]) {
      await expect(request).rejects.toBe(controller.signal.reason);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([429, 503])("cancels the delayed retry after status %i", async (status) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      response(
        {
          error: {
            code: "PROMPT_CONFIGURATION_UNAVAILABLE",
            message: "設定を取得できません。",
            requestId: "request-id",
          },
        },
        status,
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const request = getAdminPrompts(controller.signal).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    controller.abort();
    expect(await request).toMatchObject({ name: "AbortError" });
    await vi.runAllTimersAsync();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Insights GET recovery", () => {
  it.each(["empty", "HTML", "WebKit"])("recovers from a non-JSON 503 (%s)", async (kind) => {
    vi.useFakeTimers();
    const gateway = new Response(kind === "HTML" ? "<h1>Service Unavailable</h1>" : null, {
      status: 503,
    });
    if (kind === "WebKit") {
      vi.spyOn(gateway, "json").mockRejectedValue(new DOMException("Invalid JSON", "SyntaxError"));
    }
    const result = rankingsResponse();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(gateway)
      .mockResolvedValueOnce(response(result));
    vi.stubGlobal("fetch", fetchMock);
    const request = getRankings();
    await vi.advanceTimersByTimeAsync(500);
    await expect(request).resolves.toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([429, 503])("retries a gateway %i once with the same request", async (status) => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(response({ message: "Service Unavailable" }, status)),
    );
    vi.stubGlobal("fetch", fetchMock);
    const request = getCosts("month").catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(249);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(251);
    expect(await request).toMatchObject({ status });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]).toEqual(fetchMock.mock.calls[0]);
  });

  it.each([
    [401, "AUTHENTICATION_REQUIRED"],
    [503, "INSIGHTS_UNAVAILABLE"],
  ] as const)("never retries %s %s", async (status, code) => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(response({ error: { code, message: "未取得", requestId: "test" } }, status)),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(getAffectionRankings()).rejects.toMatchObject({ status, code });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
