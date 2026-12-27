import type { ParticipantSlot } from "../api/types";

export const PARTICIPANT_SLOTS: readonly ParticipantSlot[] = [
  "participant-a",
  "participant-b",
  "participant-c",
];

export const memorialParticipants = {
  "participant-a": { name: "アロナ", color: "cyan" },
  "participant-b": { name: "プラナ", color: "pink" },
  "participant-c": { name: "安倍晋三", color: "lavender" },
} as const satisfies Record<ParticipantSlot, { name: string; color: string }>;

// 議事録の筆者名は手紙の署名に合わせる。別の保存名や発言内の表記は変えない。
export function speakerName(slot: ParticipantSlot, displayName: string): string {
  const signature = memorialParticipants["participant-c"].name;
  return slot === "participant-c" && displayName === signature + "AI" ? signature : displayName;
}
