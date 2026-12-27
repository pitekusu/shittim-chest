import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { RECORD_ID, mockApi, recordDetail, renderRoute } from "../test/recordsTestUtils";
import RecordDetail, { RecordDocument } from "./RecordDetail";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("RecordDetail", () => {
  it("keeps a result summary and keyboard destinations for every visible detail section", () => {
    renderRoute(<RecordDocument record={recordDetail()} />);
    const summary = screen.getByRole("complementary", { name: "議論の結果" });
    expect(within(summary).getByText("アロナ")).toBeVisible();
    const navigation = screen.getByRole("navigation", { name: "議論内ナビゲーション" });
    expect(within(navigation).queryByRole("link", { name: "親愛度" })).not.toBeInTheDocument();
    const votes = screen.getByRole("heading", { name: "投票" });
    const scroll = vi.fn<() => void>();
    Object.defineProperty(votes, "scrollIntoView", { configurable: true, value: scroll });
    fireEvent.click(within(navigation).getByRole("link", { name: "投票" }));
    expect(votes).toHaveFocus();
    expect(scroll).toHaveBeenCalledWith({ behavior: "instant", block: "start" });
    expect(within(navigation).getByRole("link", { name: "投票" })).toHaveAttribute(
      "aria-current",
      "location",
    );
  });
  it("sets individual OGP for SPA detail and restores common metadata on leaving", () => {
    const detail = {
      ...recordDetail(),
      ogImageUrl: `https://shittim.pitekusu.dev/og/records/${RECORD_ID}/${"a".repeat(32)}.png`,
    };
    const view = renderRoute(<RecordDocument record={detail} />);
    expect(document.head.querySelector('meta[property="og:image"]')).toHaveAttribute(
      "content",
      detail.ogImageUrl,
    );
    expect(document.head.querySelectorAll('meta[property="og:image"]')).toHaveLength(1);
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `https://shittim.pitekusu.dev/records/${RECORD_ID}`,
    );
    view.unmount();
    expect(
      document.head.querySelector('meta[property="og:image"]')?.getAttribute("content"),
    ).toContain("/assets/shittim-chest-archive-og-");
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });
  it("keeps one bounded, readable preview of emoji and mixed text for both cards", () => {
    const family = "👨‍👩‍👧‍👦";
    const detail = {
      ...recordDetail(),
      question: "あ".repeat(158) + family + "です",
      requester: { ...recordDetail().requester, displayName: "青葉\nしおり" },
      completedAt: "2026-12-17T16:45:00Z",
      ogImageUrl: `https://shittim.pitekusu.dev/og/records/${RECORD_ID}/${"a".repeat(32)}.png`,
    };
    renderRoute(<RecordDocument record={detail} />);
    const question = "あ".repeat(158) + family + "…";
    const description = "依頼者　青葉 しおり　／　2026年12月18日完了";
    expect(document.title).toBe(`${question}｜シッテムの箱 議事録`);
    for (const field of ['property="og:image:alt"', 'name="twitter:image:alt"']) {
      expect(document.head.querySelector(`meta[${field}]`)).toHaveAttribute(
        "content",
        `シッテムの箱 議事録。${question}　${description}。Shittim Chest Archive。`,
      );
    }
  });
  it("shows both composite assessments without the legacy tie explanation", () => {
    const original = recordDetail();
    const detail = {
      ...original,
      voting: { rulesVersion: "entertainment-v1" as const, decidedBy: "composite_score" as const },
      votes: original.votes.map((vote) => ({
        ...vote,
        assessments: original.participants
          .filter((item) => item.slot !== vote.voter)
          .map((item) => ({
            candidate: item.slot,
            entertainment: 5,
            character: 4,
            originality: 3,
            responsiveness: 2,
            interaction: 1,
            reason: "具体的な個性がある",
          })),
      })),
    };
    renderRoute(<RecordDocument record={detail} />);
    expect(screen.getAllByText("採点の内訳を見る")).toHaveLength(3);
    expect(screen.getAllByText(/67\s*\/\s*100点/)).toHaveLength(6);
    expect(screen.getByText(/5項目/)).toBeVisible();
  });

  it("renders named votes and only the saved final result", async () => {
    mockApi();

    renderRoute(<RecordDetail />, {
      initialEntry: `/records/${RECORD_ID}`,
      path: "/records/:recordId",
    });

    expect(await screen.findByRole("heading", { name: "休日の過ごし方を決める" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "3人の意見" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "投票" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "アロナ → プラナ" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "最終決定" })).toBeVisible();
    expect(screen.getByText("勝利しました")).toBeVisible();
    expect(screen.getByText("実行する")).toBeVisible();
    const timestamp = screen.getByRole("time");
    expect(timestamp).toHaveTextContent("2026年8月15日 15:00");
    expect(timestamp).toHaveAttribute("datetime", "2026-08-15T06:00:00Z");
  });

  it("pairs each speaker's two turns by slot and keeps the full text in reading order", () => {
    const record = recordDetail();
    const lead = "先生、子どもが「見えた！　これは何の星？」と聞いたんです。";
    const rest = "少し離れた場所からも校舎の上に白い月が見えます。".repeat(9);
    const original = {
      ...record,
      participants: record.participants.toReversed(),
      initialOpinions: record.initialOpinions
        .map((opinion, index) => ({
          ...opinion,
          summary: index === 0 ? lead + rest : opinion.summary,
          proposal: "初回の本文" + index,
        }))
        .toReversed(),
      finalProposals: record.finalProposals.map((proposal, index) => ({
        ...proposal,
        proposal: "最終の本文" + index,
      })),
    };
    renderRoute(<RecordDocument record={original} />);
    const opinions = within(screen.getByRole("region", { name: "3人の意見" }));
    const turns = opinions.getAllByRole("article");
    expect(turns).toHaveLength(6);
    for (const [i, person] of ["アロナ", "プラナ", "安倍晋三"].entries()) {
      const initial = turns[i * 2];
      const final = turns[i * 2 + 1];
      expect(initial).toHaveAccessibleName(person + "の初回意見");
      expect(final).toHaveAccessibleName(person + "の最終案");
      expect(initial).toHaveTextContent("初回の本文" + i);
      expect(final).toHaveTextContent("最終の本文" + i);
    }
    expect(turns[0].querySelector("strong")?.textContent).toBe(lead);
    expect(turns[0].textContent).toContain(lead + rest);
    expect(turns[0].querySelectorAll(":scope > p").length).toBeGreaterThan(1);
    expect(original.participants[0].displayName).toBe("安倍晋三AI");
  });

  it("preserves the winner's words, including a final name, without adding a letter closing", () => {
    const record = recordDetail();
    const victoryMessage = "  <b>みなさん</b>、ありがとうございます。\n\nアロナ";
    renderRoute(
      <RecordDocument
        record={{ ...record, finalDecision: { ...record.finalDecision, victoryMessage } }}
      />,
    );
    const decision = screen.getByRole("region", { name: "最終決定" });
    expect(within(decision).getByRole("heading", { name: "勝者 アロナ" })).toBeVisible();
    const message = within(decision).getByRole("blockquote");
    expect(message.textContent).toBe(victoryMessage);
    expect(message.children).toHaveLength(0);
    expect(decision).not.toHaveTextContent("アロナより");
  });

  it("keeps the saved display name without inventing a victory message or illustration", () => {
    const record = recordDetail();
    const winner = "participant-c";
    renderRoute(
      <RecordDocument
        record={{
          ...record,
          participants: record.participants.map((person) =>
            person.slot === winner ? { ...person, displayName: "安倍晋三" } : person,
          ),
          result: { ...record.result, winner },
          finalDecision: { ...record.finalDecision, winner, victoryMessage: null },
        }}
      />,
    );
    const decision = within(screen.getByRole("region", { name: "最終決定" }));
    expect(decision.getByRole("heading", { name: "勝者 安倍晋三" })).toBeVisible();
    expect(decision.queryByRole("blockquote")).not.toBeInTheDocument();
    expect(decision.queryByRole("img")).not.toBeInTheDocument();
    expect(decision.getByText("実行する")).toBeVisible();
  });

  it("renders the applied affection change for all three participants", () => {
    const detail = {
      ...recordDetail(),
      schemaVersion: 2 as const,
      affection: {
        status: "applied" as const,
        rubricVersion: "v1",
        participants: [
          {
            participant: "participant-a" as const,
            before: 590,
            questionScore: 35,
            appliedDelta: 35,
            after: 625,
            reason:
              "私は、みんなの好みを丁寧に聞く姿勢がうれしかったです。<b>一緒に</b>考えたいと思いました。",
            reasonStatus: "available" as const,
          },
          {
            participant: "participant-b" as const,
            before: 98,
            questionScore: -43,
            appliedDelta: -43,
            after: 55,
            reason: null,
            reasonStatus: "unavailable" as const,
          },
          {
            participant: "participant-c" as const,
            before: 987,
            questionScore: 50,
            appliedDelta: 13,
            after: 1000,
            reason: null,
            reasonStatus: "not_recorded" as const,
          },
        ],
      },
    };

    // 保存順が変わっても切手の人物に正しい質問評価と消印を割り当てる。
    renderRoute(
      <RecordDocument
        record={{
          ...detail,
          affection: {
            ...detail.affection,
            participants: detail.affection.participants.toReversed(),
          },
        }}
      />,
    );

    const section = screen.getByRole("region", { name: "親愛度の変化" });
    expect(within(section).getByText("質問者")).toBeVisible();
    expect(within(section).getByText("依頼者")).toBeVisible();
    expect(within(section).getByText("依頼者のアバター")).toBeVisible();
    expect(within(section).queryByText("0 — 1000")).not.toBeInTheDocument();
    const cards = within(section).getAllByRole("article");
    const postmarks = [
      ["アロナ", "whale", "+35", "+35"],
      ["プラナ", "crane", "-43", "-43"],
      ["安倍晋三", "square", "+50", "+13"],
    ] as const;
    for (const [i, [name, seal, rating, delta]] of postmarks.entries()) {
      const card = cards[i]!;
      const view = within(card);
      expect(view.getByRole("heading", { name })).toBeInTheDocument();
      expect(card.querySelector("[data-seal]")).toHaveAttribute("data-seal", seal);
      expect(view.getByText(delta, { selector: "span" })).toBeVisible();
      expect(view.getByText(rating === delta ? "質問評価" : "実増減")).toBeVisible();
      expect(view.getByText(`質問評価 ${rating}点、実増減 ${delta}点`)).toBeInTheDocument();
    }
    expect(within(cards[0]!).getByText(detail.affection.participants[0]!.reason!)).toBeVisible();
    expect(cards[0]!.querySelector("b")).toBeNull();
    expect(within(cards[1]!).getByText("感想を取得できませんでした。")).toBeVisible();
    expect(within(cards[2]!).getByText("この記録には感想が保存されていません。")).toBeVisible();
    expect(within(cards[2]!).getByText("上限のため、増加は13点になりました。")).toBeVisible();
    expect(within(section).queryAllByRole("meter")).toHaveLength(0);
    const sixHearts = within(section).getByRole("figure", {
      name: "アロナから依頼者への親愛度 625点（1000点満点、ハート10個中6個）",
    });
    const tenHearts = within(section).getByRole("figure", {
      name: "安倍晋三から依頼者への親愛度 1000点（1000点満点、ハート10個中10個）",
    });
    expect(sixHearts.querySelectorAll('[data-filled="true"]')).toHaveLength(6);
    expect(tenHearts.querySelectorAll('[data-filled="true"]')).toHaveLength(10);
    expect(sixHearts.querySelectorAll("[data-changed]")).toHaveLength(1);
    expect(cards[1]!.querySelector("[data-changed]")).toBeNull();
    expect(tenHearts.querySelector("[data-changed]")).toHaveAttribute("data-filled", "true");
  });

  it("explains that affection stayed unchanged when evaluation was unavailable", () => {
    const detail = {
      ...recordDetail(),
      schemaVersion: 2 as const,
      affection: {
        status: "unavailable" as const,
        rubricVersion: "v1",
        participants: ["participant-a", "participant-b", "participant-c"].map((participant) => ({
          participant: participant as "participant-a" | "participant-b" | "participant-c",
          before: 500,
          questionScore: null,
          appliedDelta: 0,
          after: 500,
        })),
      },
    };

    renderRoute(<RecordDocument record={detail} />);

    expect(
      screen.getByText("質問の評価を完了できなかったため、親愛度は変更されませんでした。"),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: /から一言$/ })).not.toBeInTheDocument();
    const section = screen.getByRole("region", { name: "親愛度の変化" });
    expect(section.querySelector("[data-seal]")).toBeNull();
    expect(within(section).getAllByText("質問評価 未評価")).toHaveLength(3);
    expect(within(section).getAllByRole("figure", { name: /親愛度 500点/ })).toHaveLength(3);
  });

  it.each([
    {
      before: 1000,
      questionScore: 40,
      appliedDelta: 0,
      after: 1000,
      note: "上限のため、増加は0点になりました。",
    },
    {
      before: 3,
      questionScore: -40,
      appliedDelta: -3,
      after: 0,
      note: "下限のため、減少は3点になりました。",
    },
    {
      before: 0,
      questionScore: -40,
      appliedDelta: 0,
      after: 0,
      note: "下限のため、減少は0点になりました。",
    },
  ])("explains the saved clamp without changing the candid reaction ($before)", (values) => {
    const reason = "私は、この質問を丁寧に考えたいと感じました。率直な気持ちを伝えます。";
    const detail = {
      ...recordDetail(),
      affection: {
        status: "applied" as const,
        rubricVersion: "affection-rubric-v1",
        participants: ["participant-a", "participant-b", "participant-c"].map((participant) => ({
          participant: participant as "participant-a" | "participant-b" | "participant-c",
          ...values,
          reason,
          reasonStatus: "available" as const,
        })),
      },
    };
    renderRoute(<RecordDocument record={detail} />);
    expect(screen.getAllByText(reason)).toHaveLength(3);
    expect(screen.getAllByText(values.note)).toHaveLength(3);
  });

  it("distinguishes a legacy response from confirmed unrecorded feelings", () => {
    const detail = {
      ...recordDetail(),
      affection: {
        status: "applied" as const,
        rubricVersion: "affection-rubric-v1",
        participants: ["participant-a", "participant-b", "participant-c"].map((participant) => ({
          participant: participant as "participant-a" | "participant-b" | "participant-c",
          before: 500,
          questionScore: 0,
          appliedDelta: 0,
          after: 500,
        })),
      },
    };
    renderRoute(<RecordDocument record={detail} />);
    expect(
      screen.getAllByText("感想は未取得です。オンラインで更新すると確認できます。"),
    ).toHaveLength(3);
    expect(screen.queryByText("この記録には感想が保存されていません。")).not.toBeInTheDocument();
  });
});
