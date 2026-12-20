import type { ParticipantSlot } from "../api/types";

export const memorialParticipants = {
  "participant-a": { name: "アロナ", color: "cyan" },
  "participant-b": { name: "プラナ", color: "pink" },
  "participant-c": { name: "安倍晋三AI", color: "lavender" },
} as const satisfies Record<ParticipantSlot, { name: string; color: string }>;
