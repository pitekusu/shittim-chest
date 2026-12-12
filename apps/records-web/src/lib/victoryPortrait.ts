import type { AvatarRef } from "../api/types";
import { personaAvatars } from "./personaAvatars";

export const participantPortraits = {
  ...personaAvatars,
  "participant-c": {
    ...personaAvatars["participant-c"],
    url: new URL("../assets/participant-c-cutout.png", import.meta.url).href,
  },
};

export function victoryPortrait(avatar: AvatarRef): AvatarRef {
  if (avatar.kind !== "image" || !avatar.url) return avatar;
  // The v1 wins response identifies the participant by its signed avatar object's key.
  const path = URL.parse(avatar.url)?.pathname;
  const portrait = Object.entries(participantPortraits).find(([slot]) =>
    path?.endsWith(`/participants/${slot}/avatar.webp`),
  );
  return portrait ? { ...avatar, url: portrait[1].url } : avatar;
}
