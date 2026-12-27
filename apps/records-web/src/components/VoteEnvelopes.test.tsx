import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { ParticipantSlot, RecordDetailResponse } from "../api/types";
import { memorialParticipants, PARTICIPANT_SLOTS } from "../lib/memorialParticipants";
import { RecordDocument } from "../routes/RecordDetail";
import { recordDetail, renderRoute } from "../test/recordsTestUtils";

afterEach(cleanup);

const a = "participant-a";
const b = "participant-b";
const c = "participant-c";
const name = (slot: ParticipantSlot) => memorialParticipants[slot].name;

function show(
  candidates: readonly ParticipantSlot[],
  winner: ParticipantSlot,
  decidedBy: NonNullable<RecordDetailResponse["voting"]>["decidedBy"] | null,
) {
  const original = recordDetail();
  const voteCounts = PARTICIPANT_SLOTS.map((participant) => ({
    participant,
    count: candidates.filter((slot) => slot === participant).length,
  }));
  const votes = original.votes.map((v, i) => ({ ...v, candidate: candidates[i] }));
  // 参加者・投票・集計の配列順がそれぞれ違っても、参加枠で照合できること。
  renderRoute(
    <RecordDocument
      record={{
        ...original,
        participants: [...original.participants].reverse(),
        votes: [votes[2], votes[0], votes[1]],
        result: {
          winner,
          voteCounts: [voteCounts[1], voteCounts[2], voteCounts[0]],
          tieBreakApplied: decidedBy !== "majority",
        },
        voting: decidedBy ? { rulesVersion: "entertainment-v1", decidedBy } : null,
        finalDecision: { ...original.finalDecision, winner },
      }}
    />,
  );
  return within(screen.getByRole("figure", { name: "3人の投票" }));
}

describe("開票", () => {
  it.each([
    [[b, a, a], a, "majority"],
    [[c, a, a], a, "majority"],
    [[b, c, a], c, "composite_score"],
    [[c, c, a], c, "majority"],
    [[b, a, b], b, "majority"],
    [[c, a, b], a, "tie_lottery"],
    [[b, c, b], b, "majority"],
    [[c, c, b], c, "majority"],
  ] as const)(
    "keeps each sender, recipient, reason and saved winner together for %j",
    (choices, winner, method) => {
      const ballots = show(choices, winner, method);
      const envelopes = ballots.getAllByRole("button", { name: /に一票$/u });
      expect(envelopes).toHaveLength(3);
      choices.forEach((choice, i) => {
        const sender = name(PARTICIPANT_SLOTS[i]);
        const recipient = name(choice);
        expect(envelopes[i]).toHaveTextContent(sender + "から" + recipient + "に一票");
        expect(within(envelopes[i]).getByText(recipient, { exact: true })).toBeVisible();
        const title = screen.getByRole("heading", { name: sender + " → " + recipient });
        expect(title.closest("article")).toHaveTextContent(["理由A", "理由B", "理由C"][i]);
      });
      const result = ballots.getByRole("status");
      expect(result).toHaveTextContent("勝者 " + name(winner));
      expect(result).toHaveTextContent(
        method === "majority"
          ? "2票 多数決で決定"
          : method === "composite_score"
            ? "1票 同票のため、5項目の総合評価で決定"
            : "1票 同票・同点のため、抽選で決定",
      );
      expect(screen.getByRole("complementary", { name: "議論の結果" })).toHaveTextContent(
        name(winner),
      );
      expect(result).not.toHaveTextContent("AI");
    },
  );

  it("does not invent a tie-break method for an older record", () => {
    const ballots = show([b, c, a], b, null);
    expect(ballots.getByRole("status")).toHaveTextContent(
      "勝者 プラナ 1票 同票のため、既定ルールで決定",
    );
  });

  it("keeps all results available without motion and steps through the matching reasons", () => {
    const ballots = show([b, a, b], b, "majority");
    expect(ballots.queryByRole("slider")).toBeNull();
    const prev = ballots.getByRole("button", { name: "前の票" });
    const next = ballots.getByRole("button", { name: "次の票" });
    fireEvent.click(prev);
    expect(ballots.getByRole("status")).toHaveTextContent("安倍晋三がプラナに投票");
    expect(screen.getByRole("button", { name: "安倍晋三 → プラナ" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(next);
    expect(ballots.getByRole("status")).toHaveTextContent("アロナがプラナに投票");
    fireEvent.click(ballots.getByRole("button", { name: "全票を見る" }));
    expect(ballots.queryByRole("button", { pressed: true })).toBeNull();
    expect(ballots.getByRole("status")).toHaveTextContent("勝者 プラナ");
  });

  it("prints a long saved name in full even when it contains AI", () => {
    const original = recordDetail();
    const longName = "図書委員のAI助手";
    renderRoute(
      <RecordDocument
        record={{
          ...original,
          participants: original.participants.map((p) =>
            p.slot === a ? { ...p, displayName: longName } : p,
          ),
        }}
      />,
    );
    const ballots = within(screen.getByRole("figure", { name: "3人の投票" }));
    expect(ballots.getByRole("button", { name: longName + " → プラナ" })).toBeVisible();
    expect(ballots.getByRole("status")).toHaveTextContent("勝者 " + longName);
  });
});
