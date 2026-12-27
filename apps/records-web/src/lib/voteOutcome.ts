import type { RecordDetailResponse } from "../api/types";

// 冒頭の集計と開票後の印は、どちらも保存済みの判定を読む。旧記録の同票を抽選と仮定しない。
const methods = {
  majority: { method: "多数決", reason: "", decision: "多数決で決定" },
  composite_score: {
    method: "総合評価",
    reason: "同票のため、",
    decision: "5項目の総合評価で決定",
  },
  tie_lottery: { method: "抽選", reason: "同票・同点のため、", decision: "抽選で決定" },
  legacy: { method: "同票時の判定", reason: "同票のため、", decision: "既定ルールで決定" },
} as const;

export function voteOutcome({ result, voting }: RecordDetailResponse) {
  const key = voting?.decidedBy ?? (result.tieBreakApplied ? "legacy" : "majority");
  const count = result.voteCounts.find((person) => person.participant === result.winner)!.count;
  return { ...methods[key], count, winner: result.winner };
}
