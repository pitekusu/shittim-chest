import type { AvatarRef, ParticipantSlot } from "../api/types";
import { personaAvatars } from "./personaAvatars";

export const participantPortraits = {
  ...personaAvatars,
  "participant-c": {
    ...personaAvatars["participant-c"],
    url: new URL("../assets/participant-c-cutout.png", import.meta.url).href,
  },
};

const slots = Object.keys(participantPortraits) as ParticipantSlot[];

// The wins API has no participant field. Only the known avatar object keys
// identify a slot across renames. Neither rank nor display name is an identity.
export function victoryPortrait(avatar: AvatarRef): {
  readonly participant?: ParticipantSlot;
  readonly avatar: AvatarRef;
} {
  const path = avatar.kind === "image" && avatar.url ? URL.parse(avatar.url)?.pathname : undefined;
  const participant = slots.find((slot) => path?.endsWith(`/participants/${slot}/avatar.webp`));
  return participant
    ? { participant, avatar: { ...avatar, ...participantPortraits[participant] } }
    : { avatar };
}
