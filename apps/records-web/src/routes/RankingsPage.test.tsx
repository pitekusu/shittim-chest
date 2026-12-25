import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { mockMediaQuery } from "../test/mediaQuery";
import {
  affectionRankingsResponse,
  costsResponse,
  rankingsResponse,
  renderRoute,
  response,
} from "../test/recordsTestUtils";
import RankingsPage from "./RankingsPage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function requestPath(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

function insightResponse(path: string) {
  if (path.startsWith("/api/v1/insights/affection-rankings?")) {
    return affectionRankingsResponse();
  }
  return path.includes("/costs?") ? costsResponse() : rankingsResponse();
}

function renderRankings(result: ReturnType<typeof rankingsResponse>) {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const path = requestPath(input);
      return Promise.resolve(
        response(path === "/api/v1/insights/rankings" ? result : insightResponse(path)),
      );
    }),
  );
  return renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });
}

describe("RankingsPage", () => {
  it("starts the other sections when a stalled cost request times out", async () => {
    const timeout = new AbortController();
    const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const path = requestPath(input);
      if (!path.includes("/costs?")) return Promise.resolve(response(insightResponse(path)));
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    });
    const frame = vi.fn<typeof requestAnimationFrame>().mockReturnValue(1);
    vi.stubGlobal("requestAnimationFrame", frame);
    const { container } = renderRoute(<RankingsPage />, {
      initialEntry: "/insights",
      path: "/insights",
    });
    await screen.findByRole("list", { name: "勝利回数ランキング" });
    await screen.findByRole("figure", { name: /アロナから先生への親愛度 625点/ });
    expect(frame).not.toHaveBeenCalled();
    expect(deadline).toHaveBeenCalledWith(20_000);
    timeout.abort(new DOMException("Time limit exceeded", "TimeoutError"));
    expect(await screen.findByRole("alert")).toHaveTextContent("費用を取得できません");
    expect(frame).toHaveBeenCalledTimes(1);
    const tick = frame.mock.calls[0]![0];
    tick(10000);
    tick(10500);
    expect(container.querySelector("#wins li strong [data-current]")).toHaveAttribute(
      "data-current",
      "13",
    );
    tick(13000);
    expect(container.querySelector("[data-current], [data-waiting]")).toBeNull();
  });

  it("skips the entrance for late data when the user interacts while loading", async () => {
    const rankings = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      const path = requestPath(input);
      return path === "/api/v1/insights/rankings"
        ? rankings.promise
        : Promise.resolve(response(insightResponse(path)));
    });
    const { container } = renderRoute(<RankingsPage />, {
      initialEntry: "/insights",
      path: "/insights",
    });
    await screen.findByRole("status", { name: "概算合計" });
    fireEvent.keyDown(document, { key: "Tab" });
    rankings.resolve(response(rankingsResponse()));
    await screen.findByRole("list", { name: "勝利回数ランキング" });
    expect(
      container.querySelector("[data-current], [data-waiting], [style*='stroke-dashoffset']"),
    ).toBeNull();
  });

  it("settles all counters on keyboard input and keeps a new cost period still", async () => {
    const { container } = renderRankings(rankingsResponse());
    const total = await screen.findByRole("status", { name: "概算合計" });
    expect(total.querySelector("[data-current]")).toHaveAttribute("aria-hidden", "true");
    expect(total).toHaveTextContent("¥124");
    const month = screen.getByRole("radio", { name: "今月" });
    fireEvent.keyDown(month, { key: "Tab" });
    expect(container.querySelector("[data-current], [data-waiting]")).toBeNull();
    fireEvent.click(month);
    expect(await screen.findByRole("status", { name: "概算合計" })).toHaveTextContent("¥124");
    expect(container.querySelector("[data-current], [data-waiting]")).toBeNull();
  });

  it("honours a motion preference change immediately and never restarts the counters", async () => {
    const motion = mockMediaQuery(
      "(prefers-reduced-motion: reduce), (forced-colors: active)",
      false,
    );
    const { container } = renderRankings(rankingsResponse());
    const affection = await screen.findByRole("figure", { name: /アロナから先生への親愛度 625点/ });
    expect(affection.querySelector("[data-waiting]")).not.toBeNull();
    act(() => motion.change(true));
    expect(container.querySelector("[data-current], [data-waiting]")).toBeNull();
    act(() => motion.change(false));
    expect(container.querySelector("[data-current], [data-waiting]")).toBeNull();
  });

  it("keeps the four cost rows when the response predates the AWS split", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = requestPath(input);
        return Promise.resolve(response(insightResponse(path)));
      }),
    );

    renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });

    expect(await screen.findByRole("heading", { name: "いろいろな記録" })).toBeVisible();
    const wins = screen.getByRole("region", { name: "勝利回数" });
    const requestsPanel = screen.getByRole("region", { name: "依頼回数" });
    expect(await within(wins).findByRole("heading", { name: "アロナ" })).toBeVisible();
    expect(wins).toHaveTextContent("アロナとプラナは2勝差");
    expect(within(wins).getByText("37%")).toBeVisible();
    expect(wins).toHaveTextContent("全勝利の37%");
    expect(
      within(wins).getByRole("status", { name: "勝利回数ランキングの合計" }),
    ).toHaveTextContent("全54勝");
    expect(
      within(requestsPanel).getByRole("status", { name: "依頼回数ランキングの上位合計" }),
    ).toHaveTextContent("上位3人で32回");
    const standings = within(wins).getByRole("list", { name: "勝利回数ランキング" });
    const winners = within(standings).getAllByRole("listitem");
    expect(winners).toHaveLength(3);
    expect(winners[0].textContent).toMatch(/1位.*アロナ.*20勝.*37%/);
    expect(winners[1].textContent).toMatch(/2位.*プラナ.*18勝.*33%/);
    expect(winners[2].textContent).toMatch(/3位.*安倍晋三AI.*16勝.*30%/);
    const requests = within(requestsPanel).getByRole("table", { name: /^依頼回数ランキング/u });
    expect(within(requests).getAllByRole("row", { name: /1位.*12.*38%/ })).toHaveLength(2);
    expect(within(requests).getByRole("row", { name: /3位.*先生.*8.*25%/ })).toBeVisible();
    for (const panel of [wins, requestsPanel]) {
      const time = panel.querySelector("time");
      expect(time).toHaveTextContent("2026年8月22日 09:00");
      expect(time).toHaveAttribute("datetime", "2026-08-22T00:00:00Z");
    }
    const costs = await screen.findByRole("region", { name: "概算費用" });
    expect(within(costs).getByText("¥124")).toBeVisible();
    expect(within(costs).getByText("¥1")).toBeVisible();
    expect(within(costs).getByText("¥2")).toBeVisible();
    expect(within(costs).getByText("¥100")).toBeVisible();
    expect(within(costs).getByText("¥22")).toBeVisible();
    expect(within(costs).getByText("1%未満")).toBeVisible();
    expect(within(costs).getByText("81%")).toBeVisible();
    const costTable = within(costs).getByRole("table", { name: "費用の内訳" });
    const costRows = within(costTable).getAllByRole("rowheader");
    const categories = ["Fargate", "Lambda", "その他AWS", "OpenAI"];
    expect(costRows).toHaveLength(categories.length);
    for (const [index, category] of categories.entries()) {
      expect(within(costRows[index]!).getByText(category)).toBeVisible();
    }
    expect(within(costs).getByText("一部集計中")).toBeVisible();
    expect(costs).toHaveTextContent("Route 53の共有固定費は含みません。");
    expect(within(costs).getByRole("radio", { name: "直近7日" })).toBeChecked();
    const affection = screen.getByRole("region", { name: "親愛度ランキング" });
    expect(within(affection).getByRole("heading", { name: "親愛度ランキング" })).toBeVisible();
    expect(within(affection).getByRole("heading", { name: "アロナ" })).toBeVisible();
    expect(within(affection).getByRole("heading", { name: "プラナ" })).toBeVisible();
    expect(within(affection).getByRole("heading", { name: "安倍晋三AI" })).toBeVisible();
    for (const participantName of ["アロナ", "プラナ", "安倍晋三AI"]) {
      const ranking = within(affection).getByRole("region", { name: participantName });
      expect(ranking.querySelector("header img")).toHaveAttribute("alt", "");
      expect(within(ranking).queryByRole("img")).toBeNull();
    }
    const fullHearts = within(affection).getByRole("figure", {
      name: "安倍晋三AIからパワー系ウナギへの親愛度 1000点（1000点満点、ハート10個中10個）",
    });
    expect(fullHearts.querySelectorAll('svg[data-filled="true"]')).toHaveLength(10);
    const fiveHearts = within(affection).getByRole("figure", {
      name: "プラナから先生への親愛度 500点（1000点満点、ハート10個中5個）",
    });
    expect(fiveHearts.querySelectorAll('svg[data-filled="true"]')).toHaveLength(5);
    const fourHearts = within(affection).getByRole("figure", {
      name: "安倍晋三AIから先生への親愛度 480点（1000点満点、ハート10個中4個）",
    });
    expect(fourHearts.querySelectorAll('svg[data-filled="true"]')).toHaveLength(4);
    expect(
      within(affection).getAllByText("メモリアルロビーのリセット 2回", { exact: true }),
    ).toHaveLength(3);
  });

  it("keeps equal winners together without declaring a sole leader or a lead", async () => {
    const result = rankingsResponse();
    result.wins[1] = { ...result.wins[1]!, rank: 1, count: 20 };
    renderRankings(result);
    const wins = await screen.findByRole("region", { name: "勝利回数" });
    expect(await within(wins).findByText("同率1位")).toBeVisible();
    const rows = within(wins).getAllByRole("listitem");
    expect(rows[0].textContent).toMatch(/1位.*アロナ.*20勝/);
    expect(rows[1].textContent).toMatch(/1位.*プラナ.*20勝/);
    expect(rows[2].textContent).toMatch(/3位.*安倍晋三AI/);
    expect(rows.map((row) => row.dataset.first)).toEqual(["true", "true", "false"]);
    expect(within(wins).queryByText(/勝差/)).not.toBeInTheDocument();
  });

  it("keeps every zero-count participant visible without announcing a winner", async () => {
    const result = rankingsResponse();
    result.wins = result.wins.map((entry) => ({ ...entry, count: 0, rank: 1 }));
    renderRankings(result);
    const wins = await screen.findByRole("region", { name: "勝利回数" });
    const list = await within(wins).findByRole("list", { name: "勝利回数ランキング" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.textContent).toMatch(/0勝.*0%/);
      expect(row).not.toHaveTextContent("1位");
      expect(row).toHaveAttribute("data-first", "false");
    }
    expect(within(wins).queryByText("同率1位")).not.toBeInTheDocument();
    expect(within(wins).queryByText(/勝差/)).not.toBeInTheDocument();
  });

  it("reports the lead once when two runners-up have the same count", async () => {
    const result = rankingsResponse();
    result.wins[2] = { ...result.wins[2]!, rank: 2, count: 18 };
    renderRankings(result);
    const wins = await screen.findByRole("region", { name: "勝利回数" });
    expect(await within(wins).findByText("2勝差")).toBeVisible();
    expect(wins).toHaveTextContent("アロナと2位は2勝差");
    const seconds = within(wins).getAllByRole("listitem").slice(1);
    expect(seconds).toHaveLength(2);
    for (const row of seconds) expect(row.textContent).toMatch(/2位.*18勝/);
  });

  it("shows rounded shares for small counts, and distinguishes them from zero", async () => {
    const result = rankingsResponse();
    result.requests = [
      { ...result.requests[0]!, rank: 1, count: 387 },
      { ...result.requests[1]!, rank: 2, count: 3 },
      { ...result.requests[2]!, rank: 3, count: 1 },
      { ...result.requests[2]!, rank: 4, count: 0, displayName: "未集計の先生" },
    ];
    renderRankings(result);
    const table = await screen.findByRole("table", { name: /^依頼回数ランキング/u });
    expect(within(table).getByRole("row", { name: /2位.*吹雪型JC.*3.*1%$/ })).toBeVisible();
    expect(within(table).getByRole("row", { name: /3位.*先生.*1.*1%未満/ })).toBeVisible();
    expect(within(table).getByRole("row", { name: /4位.*未集計の先生.*0.*0%/ })).toBeVisible();
  });

  it("shows only the sole participant when there is no runner-up", async () => {
    const result = rankingsResponse();
    result.wins = result.wins.slice(0, 1);
    result.requests = result.requests.slice(0, 1);
    renderRankings(result);
    const wins = await screen.findByRole("region", { name: "勝利回数" });
    expect(await within(wins).findByRole("heading", { name: "アロナ" })).toBeVisible();
    expect(within(wins).getByText("100%")).toBeVisible();
    expect(wins).toHaveTextContent("全勝利の100%");
    expect(within(wins).getAllByRole("listitem")).toHaveLength(1);
    expect(within(wins).queryByText(/勝差/)).not.toBeInTheDocument();
    const requests = screen.getByRole("table", { name: /^依頼回数ランキング/u });
    expect(within(requests).getAllByRole("row")).toHaveLength(2);
    expect(within(requests).getByRole("row", { name: /1位.*12.*100%/ })).toBeVisible();
  });

  it("shows an empty ranking without inventing places", async () => {
    renderRankings({ ...rankingsResponse(), wins: [], requests: [] });
    for (const name of ["勝利回数", "依頼回数"]) {
      const panel = await screen.findByRole("region", { name });
      expect(await within(panel).findByText("まだ集計対象がありません")).toBeVisible();
      expect(within(panel).queryByRole("table")).not.toBeInTheDocument();
      expect(within(panel).queryByRole("list")).not.toBeInTheDocument();
    }
  });

  it.each([
    { slots: ["c", "a", "b"], expected: ["安倍晋三AI", "アロナ", "プラナ"] },
    { slots: ["c", "a", "a"], expected: ["アロナ", "プラナ", "安倍晋三AI"] },
    { slots: ["c", "a", "unknown"], expected: ["アロナ", "プラナ", "安倍晋三AI"] },
  ])(
    "aligns affection columns only for three unique portrait keys ($slots)",
    async ({ slots, expected }) => {
      const result = rankingsResponse();
      result.wins = result.wins.map((entry, index) => ({
        ...entry,
        displayName: `改名後の参加者${index + 1}`,
        avatar: {
          ...entry.avatar,
          kind: "image",
          url: `https://assets.example/participants/participant-${slots[index]}/avatar.webp?format=webp`,
        },
      }));
      const { client } = renderRankings(result);
      const affection = screen.getByRole("region", { name: "親愛度ランキング" });
      await screen.findByRole("heading", { name: "改名後の参加者1" });
      await waitFor(() =>
        expect(
          within(affection)
            .getAllByRole("heading", { level: 3 })
            .map((h) => h.textContent),
        ).toEqual(expected),
      );
      expect(client.getQueryData(["affection-rankings"])).toMatchObject({
        pages: [
          {
            rankings: [
              { participant: "participant-a" },
              { participant: "participant-b" },
              { participant: "participant-c" },
            ],
          },
        ],
      });
    },
  );

  it("keeps the first grapheme and the full name if an avatar fails", async () => {
    const result = rankingsResponse();
    result.requests[0] = {
      ...result.requests[0]!,
      displayName: "👩‍🚀宇宙観測会",
      avatar: {
        ...result.requests[0]!.avatar,
        kind: "image",
        url: "https://assets.example/unavailable.webp",
      },
    };
    renderRankings(result);
    const name = await screen.findByRole("rowheader", { name: "👩‍🚀宇宙観測会" });
    const image = name.querySelector("img")!;
    expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
    fireEvent.error(image);
    expect(within(name).getByText("👩‍🚀")).toBeVisible();
    expect(name).toHaveAccessibleName("👩‍🚀宇宙観測会");
  });

  it("shows affection through third rank including ties and stops paging past the visible ranks", async () => {
    const affection = affectionRankingsResponse();
    affection.rankings = affection.rankings.map((ranking) => ({
      ...ranking,
      entries: [1000, 900, 800, 800, 700].map((score, index) => ({
        rank: index === 3 ? 3 : index + 1,
        score,
        displayName: `親愛度の質問者${index + 1}`,
        avatar: ranking.entries[0]!.avatar,
      })),
    }));
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = requestPath(input);
        requests.push(path);
        return Promise.resolve(
          response(
            path.startsWith("/api/v1/insights/affection-rankings?")
              ? { ...affection, nextCursor: "lower-ranks" }
              : insightResponse(path),
          ),
        );
      }),
    );

    renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });
    const panel = await screen.findByRole("region", { name: "親愛度ランキング" });
    await waitFor(() => expect(within(panel).getAllByRole("listitem")).toHaveLength(12));
    expect(within(panel).getAllByText("親愛度の質問者4")).toHaveLength(3);
    expect(within(panel).queryByText("親愛度の質問者5")).not.toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: "親愛度ランキングの続きを読み込む" }),
    ).not.toBeInTheDocument();
    expect(
      requests.filter((path) => path.startsWith("/api/v1/insights/affection-rankings?")),
    ).toEqual(["/api/v1/insights/affection-rankings?limit=50"]);
  });

  it("announces the current persona name without a duplicate portrait or live hearts", async () => {
    const renamedAffection = affectionRankingsResponse();
    renamedAffection.rankings[0].displayName = "アロナ改";
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = requestPath(input);
        return Promise.resolve(
          response(
            path.startsWith("/api/v1/insights/affection-rankings?")
              ? renamedAffection
              : insightResponse(path),
          ),
        );
      }),
    );

    renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });

    const affection = await screen.findByRole("region", { name: "親愛度ランキング" });
    expect(await within(affection).findByRole("heading", { name: "アロナ改" })).toBeVisible();
    const renamed = within(affection).getByRole("region", { name: "アロナ改" });
    expect(renamed.querySelector("header img")).toHaveAttribute("alt", "");
    expect(within(renamed).queryByRole("img")).toBeNull();
    expect(within(affection).queryByRole("heading", { name: "アロナ" })).toBeNull();
    const heartsLabel = "アロナ改からパワー系ウナギへの親愛度 987点（1000点満点、ハート10個中9個）";
    expect(within(affection).getByRole("figure", { name: heartsLabel })).toBeVisible();
    expect(within(affection).queryByRole("status", { name: heartsLabel })).not.toBeInTheDocument();
  });

  it("fetches costs independently when the Japanese period changes", async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = requestPath(input);
        requests.push(path);
        if (path.startsWith("/api/v1/insights/affection-rankings?")) {
          return Promise.resolve(response(affectionRankingsResponse()));
        }
        const period = path.includes("period=all") ? "all" : "week";
        return Promise.resolve(
          response(path.includes("/costs?") ? costsResponse(period) : rankingsResponse()),
        );
      }),
    );

    renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });
    await screen.findByText("¥124");
    expect(screen.queryByRole("radio", { name: "今日" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "全期間" }));

    await waitFor(() =>
      expect(requests).toContain("/api/v1/insights/costs?period=all&contract=aws-breakdown-v1"),
    );
    expect(requests.filter((request) => request === "/api/v1/insights/rankings")).toHaveLength(1);
  });

  it("appends every participant from the next affection page on explicit request", async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = requestPath(input);
        requests.push(path);
        if (path.startsWith("/api/v1/insights/affection-rankings?")) {
          const first = affectionRankingsResponse();
          const cursor = new URL(path, "https://records.example").searchParams.get("cursor");
          return Promise.resolve(
            response(
              cursor === "next-page"
                ? {
                    ...first,
                    rankings: first.rankings.map((ranking) => ({
                      ...ranking,
                      entries: [
                        {
                          rank: 3,
                          displayName: "追加の質問者",
                          avatar: {
                            kind: "placeholder",
                            url: null,
                            alt: "追加の質問者のアバター",
                            fallbackVariant: "lavender",
                          },
                          score: 400,
                        },
                      ],
                    })),
                    nextCursor: null,
                  }
                : { ...first, nextCursor: "next-page" },
            ),
          );
        }
        return Promise.resolve(response(insightResponse(path)));
      }),
    );

    renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });

    const affection = await screen.findByRole("region", { name: "親愛度ランキング" });
    expect(await within(affection).findAllByRole("listitem")).toHaveLength(6);
    fireEvent.click(within(affection).getByRole("button", { name: "4位以下を表示" }));
    fireEvent.click(
      within(affection).getByRole("button", {
        name: "親愛度ランキングの続きを読み込む",
      }),
    );

    await waitFor(() => expect(within(affection).getAllByRole("listitem")).toHaveLength(9));
    expect(within(affection).getAllByText("追加の質問者")).toHaveLength(3);
    expect(
      within(affection).queryByRole("button", {
        name: "親愛度ランキングの続きを読み込む",
      }),
    ).not.toBeInTheDocument();
    expect(requests).toContain("/api/v1/insights/affection-rankings?limit=50&cursor=next-page");
  });

  it("keeps loaded affection entries visible while retrying a failed next page", async () => {
    let nextPageAttempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = requestPath(input);
        if (path.startsWith("/api/v1/insights/affection-rankings?")) {
          const first = affectionRankingsResponse();
          const cursor = new URL(path, "https://records.example").searchParams.get("cursor");
          if (cursor === null) {
            return Promise.resolve(response({ ...first, nextCursor: "next-page" }));
          }
          nextPageAttempts += 1;
          if (nextPageAttempts === 1) {
            return Promise.resolve(
              response(
                {
                  error: {
                    code: "INTERNAL_ERROR",
                    message: "続きを取得できませんでした。",
                    requestId: "request-id",
                  },
                },
                500,
              ),
            );
          }
          return Promise.resolve(
            response({
              ...first,
              rankings: first.rankings.map((ranking) => ({
                ...ranking,
                entries: [
                  {
                    rank: 3,
                    displayName: "再試行で追加",
                    avatar: {
                      kind: "placeholder",
                      url: null,
                      alt: "再試行で追加のアバター",
                      fallbackVariant: "cyan",
                    },
                    score: 400,
                  },
                ],
              })),
              nextCursor: null,
            }),
          );
        }
        return Promise.resolve(response(insightResponse(path)));
      }),
    );

    renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });
    const affection = await screen.findByRole("region", { name: "親愛度ランキング" });
    fireEvent.click(await within(affection).findByRole("button", { name: "4位以下を表示" }));
    fireEvent.click(
      await within(affection).findByRole("button", {
        name: "親愛度ランキングの続きを読み込む",
      }),
    );

    expect(await within(affection).findByRole("alert")).toHaveTextContent(
      "続きを取得できませんでした。",
    );
    expect(within(affection).getAllByRole("listitem")).toHaveLength(6);
    fireEvent.click(
      within(affection).getByRole("button", {
        name: "親愛度ランキングの続きを読み込む",
      }),
    );

    await waitFor(() => expect(within(affection).getAllByRole("listitem")).toHaveLength(9));
    expect(within(affection).getAllByText("再試行で追加")).toHaveLength(3);
  });

  it("keeps rankings visible when converted costs are unavailable", async () => {
    const unavailableCosts = {
      ...costsResponse(),
      total: "0.000000",
      breakdown: {
        fargate: "0.000000",
        lambda: "0.000000",
        openai: "0.000000",
        otherAws: "0.000000",
      },
      conversion: { ...costsResponse().conversion, updatedAt: null },
      updatedAt: null,
      status: "unavailable",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          response(
            requestPath(input).startsWith("/api/v1/insights/affection-rankings?")
              ? affectionRankingsResponse()
              : requestPath(input).includes("/costs?")
                ? unavailableCosts
                : rankingsResponse(),
          ),
        ),
      ),
    );

    renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });

    expect(await screen.findByRole("heading", { name: "勝利回数" })).toBeVisible();
    const costs = screen.getByRole("region", { name: "概算費用" });
    expect(await within(costs).findByText("費用を取得できません")).toBeVisible();
    expect(within(costs).getByText("有効な日次換算値がまだありません。")).toBeVisible();
  });

  it("shows snapshot preparation independently in both ranking panels", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          response(
            {
              error: {
                code: "INSIGHTS_UNAVAILABLE",
                message: "集計を準備しています。",
                requestId: "request-id",
              },
            },
            503,
          ),
        ),
      ),
    );

    renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });

    expect(await screen.findAllByText("集計を準備しています")).toHaveLength(2);
    expect(screen.getByText("親愛度ランキングを準備しています")).toBeVisible();
    expect(screen.getAllByRole("status")).toHaveLength(3);
  });

  it("keeps existing insights visible when affection rankings fail independently", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path = requestPath(input);
        if (path.startsWith("/api/v1/insights/affection-rankings?")) {
          return Promise.resolve(
            response(
              {
                error: {
                  code: "INTERNAL_ERROR",
                  message: "親愛度を取得できませんでした。",
                  requestId: "request-id",
                },
              },
              500,
            ),
          );
        }
        return Promise.resolve(response(insightResponse(path)));
      }),
    );

    renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });

    expect(await screen.findByText("親愛度ランキングを読み込めませんでした")).toBeVisible();
    expect(screen.getByRole("region", { name: "勝利回数" })).toBeVisible();
    expect(screen.getByRole("region", { name: "概算費用" })).toBeVisible();
  });
});

function lowerAffection() {
  const first = affectionRankingsResponse();
  return {
    ...first,
    rankings: first.rankings.map((ranking) => ({
      ...ranking,
      entries: [
        ...ranking.entries,
        { ...ranking.entries[1]!, rank: 3, displayName: "3位の先生", score: 400 },
        { ...ranking.entries[1]!, rank: 4, displayName: "4位の先生", score: 300 },
      ],
    })),
  };
}

it("opens all three affection lists without fetching and preserves lower ranks when closed", async () => {
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const path = requestPath(input);
      if (path.includes("affection-rankings")) {
        reads++;
        return Promise.resolve(response(lowerAffection()));
      }
      return Promise.resolve(response(insightResponse(path)));
    }),
  );
  renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });
  const panel = await screen.findByRole("region", { name: "親愛度ランキング" });
  const toggle = await within(panel).findByRole("button", { name: "4位以下を表示" });
  expect(within(panel).getAllByRole("listitem")).toHaveLength(9);
  expect(within(panel).queryByText("4位の先生")).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBeInTheDocument();
  expect(within(panel).getAllByText("4位の先生")).toHaveLength(3);
  expect(reads).toBe(1);
  fireEvent.click(toggle);
  expect(within(panel).getAllByRole("listitem")).toHaveLength(9);
  fireEvent.click(toggle);
  expect(within(panel).getAllByRole("listitem")).toHaveLength(12);
  expect(reads).toBe(1);
});

it("keeps a pending page when collapsed and never reopens on completion", async () => {
  const first = { ...lowerAffection(), nextCursor: "next-page" };
  let finishPage: ((value: Response) => void) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const path = requestPath(input);
      if (path.includes("affection-rankings")) {
        if (path.includes("cursor=")) {
          const { promise, resolve } = Promise.withResolvers<Response>();
          finishPage = resolve;
          return promise;
        }
        return Promise.resolve(response(first));
      }
      return Promise.resolve(response(insightResponse(path)));
    }),
  );
  renderRoute(<RankingsPage />, { initialEntry: "/insights", path: "/insights" });
  const panel = await screen.findByRole("region", { name: "親愛度ランキング" });
  const toggle = await within(panel).findByRole("button", { name: "4位以下を表示" });
  fireEvent.click(toggle);
  fireEvent.click(within(panel).getByRole("button", { name: "親愛度ランキングの続きを読み込む" }));
  await waitFor(() => expect(finishPage).toBeDefined());
  fireEvent.click(toggle);
  await act(async () =>
    finishPage!(
      response({
        ...first,
        nextCursor: null,
        rankings: first.rankings.map((ranking) => ({
          ...ranking,
          entries: [{ ...ranking.entries[1]!, rank: 5, displayName: "5位の先生", score: 200 }],
        })),
      }),
    ),
  );
  await waitFor(() => expect(panel).toHaveAttribute("aria-busy", "false"));
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(within(panel).queryByText("5位の先生")).not.toBeInTheDocument();
  fireEvent.click(toggle);
  expect(await within(panel).findAllByText("5位の先生")).toHaveLength(3);
  expect(
    within(panel).queryByRole("button", { name: "親愛度ランキングの続きを読み込む" }),
  ).not.toBeInTheDocument();
});

it("shows refetch failure while collapsed without discarding top entries", async () => {
  let failed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const path = requestPath(input);
      if (path.includes("affection-rankings"))
        return Promise.resolve(
          failed
            ? response(
                {
                  error: {
                    code: "INTERNAL_ERROR",
                    message: "更新できませんでした",
                    requestId: "test-request",
                  },
                },
                500,
              )
            : response(lowerAffection()),
        );
      return Promise.resolve(response(insightResponse(path)));
    }),
  );
  const { client } = renderRoute(<RankingsPage />, {
    initialEntry: "/insights",
    path: "/insights",
  });
  const panel = await screen.findByRole("region", { name: "親愛度ランキング" });
  await within(panel).findByRole("button", { name: "4位以下を表示" });
  failed = true;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["affection-rankings"] });
  });
  expect(await within(panel).findByRole("alert")).toHaveTextContent("更新できませんでした");
  expect(within(panel).getAllByRole("listitem")).toHaveLength(9);
  expect(within(panel).getByRole("button", { name: "4位以下を表示" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});
