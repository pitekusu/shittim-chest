import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vite-plus/test";

import type {
  AvatarRef,
  ParticipantSlot,
  RecordDetailResponse,
  SessionResponse,
} from "../api/types";
import { RecordsArchiveProvider } from "../hooks/useRecordsArchive";

export const RECORD_ID = "r".repeat(43);

export function placeholder(
  displayName: string,
  fallbackVariant: AvatarRef["fallbackVariant"],
): AvatarRef {
  return {
    kind: "placeholder",
    url: null,
    alt: `${displayName}のアバター`,
    fallbackVariant,
  };
}

export function recordDetail(): RecordDetailResponse {
  const participants: RecordDetailResponse["participants"] = [
    ["participant-a", "アロナ", "cyan"],
    ["participant-b", "プラナ", "pink"],
    ["participant-c", "安倍晋三AI", "lavender"],
  ].map(([slot, displayName, fallbackVariant]) => ({
    slot: slot as ParticipantSlot,
    displayName,
    avatar: placeholder(displayName!, fallbackVariant as AvatarRef["fallbackVariant"]),
  }));
  return {
    schemaVersion: 2,
    recordId: RECORD_ID,
    completedAt: "2026-08-15T06:00:00Z",
    question: "休日の過ごし方を決める",
    requester: { displayName: "依頼者", avatar: placeholder("依頼者", "cyan") },
    participants,
    initialOpinions: participants.map(({ slot }) => ({
      participant: slot,
      summary: "要約",
      proposal: "初回意見",
    })),
    finalProposals: participants.map(({ slot }) => ({
      participant: slot,
      title: "最終案",
      proposal: "完成した提案",
    })),
    votes: [
      { voter: "participant-a", candidate: "participant-b", reason: "理由A" },
      { voter: "participant-b", candidate: "participant-a", reason: "理由B" },
      { voter: "participant-c", candidate: "participant-a", reason: "理由C" },
    ],
    result: {
      winner: "participant-a",
      voteCounts: [
        { participant: "participant-a", count: 2 },
        { participant: "participant-b", count: 1 },
        { participant: "participant-c", count: 0 },
      ],
      tieBreakApplied: false,
    },
    finalDecision: {
      winner: "participant-a",
      victoryMessage: "勝利しました",
      decision: "最終決定",
      actions: ["実行する"],
      caveats: ["注意する"],
    },
    affection: null,
  };
}

export function authenticatedSession(isAdmin = false): SessionResponse & { authenticated: true } {
  return {
    schemaVersion: 1,
    authenticated: true,
    isAdmin,
    user: { displayName: "閲覧者", avatar: placeholder("閲覧者", "cyan") },
    csrfToken: "csrf-token",
  };
}

export function listResponse() {
  const detail = recordDetail();
  return {
    schemaVersion: 1,
    items: [
      {
        schemaVersion: 1,
        recordId: detail.recordId,
        completedAt: detail.completedAt,
        questionPreview: detail.question,
        requester: detail.requester,
        participants: detail.participants,
        result: detail.result,
      },
    ],
    nextCursor: null,
  };
}

export function rankingsResponse() {
  return {
    schemaVersion: 1,
    wins: [
      { rank: 1, displayName: "アロナ", avatar: placeholder("アロナ", "cyan"), count: 20 },
      { rank: 2, displayName: "プラナ", avatar: placeholder("プラナ", "pink"), count: 18 },
      {
        rank: 3,
        displayName: "安倍晋三AI",
        avatar: placeholder("安倍晋三AI", "lavender"),
        count: 16,
      },
    ],
    requests: [
      {
        rank: 1,
        displayName: "パワー系ウナギ",
        avatar: placeholder("パワー系ウナギ", "cyan"),
        count: 12,
      },
      {
        rank: 1,
        displayName: "吹雪型JC",
        avatar: placeholder("吹雪型JC", "pink"),
        count: 12,
      },
      {
        rank: 3,
        displayName: "先生",
        avatar: placeholder("先生", "lavender"),
        count: 8,
      },
    ],
    generatedAt: "2026-08-22T00:00:00Z",
  };
}

export function affectionRankingsResponse() {
  const requesters = [
    {
      rank: 1,
      displayName: "パワー系ウナギ",
      avatar: placeholder("パワー系ウナギ", "cyan"),
      score: 987,
      resetCount: 2,
    },
    {
      rank: 2,
      displayName: "先生",
      avatar: placeholder("先生", "pink"),
      score: 625,
    },
  ];
  return {
    schemaVersion: 1,
    generatedAt: "2026-08-22T00:05:00Z",
    defaultScore: 500,
    maxScore: 1000,
    rankings: [
      { participant: "participant-a", displayName: "アロナ", entries: requesters },
      {
        participant: "participant-b",
        displayName: "プラナ",
        entries: requesters.map((entry, index) => ({
          ...entry,
          rank: index + 1,
          score: index === 0 ? 755 : 500,
        })),
      },
      {
        participant: "participant-c",
        displayName: "安倍晋三AI",
        entries: requesters.map((entry, index) => ({
          ...entry,
          rank: index + 1,
          score: index === 0 ? 1000 : 480,
        })),
      },
    ],
    nextCursor: null,
  };
}

export function costsResponse(period: "today" | "week" | "month" | "all" = "week") {
  return {
    schemaVersion: 1,
    period,
    timeZone: "Asia/Tokyo",
    startDate: period === "today" ? "2026-08-23" : "2026-08-17",
    endDate: "2026-08-23",
    currency: "JPY",
    total: "123.456789",
    breakdown: {
      fargate: "0.000001",
      lambda: "2.000000",
      openai: "100.000000",
      otherAws: "21.456788",
    },
    conversion: {
      source: "frankfurter-v2",
      method: "daily-reference-rate",
      baseCurrency: "USD",
      updatedAt: "2026-08-23T12:17:00+09:00",
    },
    updatedAt: "2026-08-23T12:17:00+09:00",
    status: "partial",
  };
}

export function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function mockApi(
  session: SessionResponse = authenticatedSession(),
  rankings: unknown = rankingsResponse(),
  costs: unknown = costsResponse(),
) {
  const requests: string[] = [];
  let currentSession = session;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requests.push(path);
      if (path === "/api/v1/session?contract=admin-v1") {
        return Promise.resolve(response(currentSession));
      }
      if (path === "/api/v1/logout") {
        currentSession = {
          schemaVersion: 1,
          authenticated: false,
          isAdmin: false,
          user: null,
          csrfToken: null,
        };
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (path.startsWith("/api/v1/records/requesters")) {
        return Promise.resolve(
          response({
            schemaVersion: 1,
            items: [listResponse().items[0]!.requester],
            nextCursor: null,
          }),
        );
      }
      if (path === "/api/v1/records/search?contract=record-followups-v1") {
        const criteria = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
          search: string;
          requester?: string;
        };
        const item = listResponse().items[0]!;
        const winnerName =
          item.participants.find((participant) => participant.slot === item.result.winner)
            ?.displayName ?? "";
        const matches =
          (!criteria.search ||
            [recordDetail().question, winnerName].some((value) =>
              value.toLocaleLowerCase("ja-JP").includes(criteria.search.toLocaleLowerCase("ja-JP")),
            )) &&
          (!criteria.requester || criteria.requester === item.requester.displayName);
        return Promise.resolve(response({ ...listResponse(), items: matches ? [item] : [] }));
      }
      if (path.startsWith("/api/v1/records?")) return Promise.resolve(response(listResponse()));
      if (path === `/api/v1/records/${RECORD_ID}?contract=record-illustration-v1`) {
        return Promise.resolve(response(recordDetail()));
      }
      if (path === "/api/v1/insights/rankings") {
        return Promise.resolve(response(rankings));
      }
      if (path.startsWith("/api/v1/insights/affection-rankings?")) {
        return Promise.resolve(response(affectionRankingsResponse()));
      }
      if (path.startsWith("/api/v1/insights/costs?")) {
        return Promise.resolve(response(costs));
      }
      if (path === "/api/v1/admin/status") {
        return Promise.resolve(
          response({
            schemaVersion: 1,
            generatedAt: "2026-08-24T03:00:00Z",
            expiresAt: "2026-08-24T03:01:00Z",
            stale: false,
            overall: {
              state: "healthy",
              criticalAlarms: 0,
              warningAlarms: 0,
              partial: false,
              activeAlarms: [],
            },
            sections: [],
          }),
        );
      }
      if (path === "/api/v1/memorial") {
        return Promise.resolve(
          response({
            schemaVersion: 1,
            state: "locked",
            cycle: 1,
            resetCount: 0,
            unlockedParticipant: null,
            unlockedAt: null,
            uploadReady: false,
            latestReadyCycle: null,
            memories: [],
          }),
        );
      }
      throw new Error(`Unexpected request: ${path}`);
    }),
  );
  return requests;
}

export function renderRoute(
  element: ReactElement,
  {
    initialEntry = "/",
    path = "/",
  }: { readonly initialEntry?: string; readonly path?: string } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <RecordsArchiveProvider>
          <MemoryRouter initialEntries={[initialEntry]}>
            <Routes>
              <Route path={path} element={element} />
            </Routes>
          </MemoryRouter>
        </RecordsArchiveProvider>
      </QueryClientProvider>,
    ),
  };
}
