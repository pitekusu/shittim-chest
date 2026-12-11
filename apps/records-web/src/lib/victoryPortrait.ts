import type { AvatarRef } from "../api/types";
import { personaAvatars } from "./personaAvatars";

const portraits = {
  "/participants/participant-a/avatar.webp": personaAvatars["participant-a"].url,
  "/participants/participant-b/avatar.webp": personaAvatars["participant-b"].url,
  "/participants/participant-c/avatar.webp": new URL(
    "../assets/participant-c-cutout.png",
    import.meta.url,
  ).href,
};

export function victoryPortrait(avatar: AvatarRef): AvatarRef {
  if (avatar.kind !== "image" || !avatar.url) return avatar;
  // The v1 wins response identifies the participant by its signed avatar object's key.
  const path = URL.parse(avatar.url)?.pathname;
  const portrait = Object.entries(portraits).find(([key]) => path?.endsWith(key));
  return portrait ? { ...avatar, url: portrait[1] } : avatar;
}
