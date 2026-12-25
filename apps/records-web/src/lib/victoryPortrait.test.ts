// @vitest-environment node

import { describe, expect, it } from "vite-plus/test";

import type { AvatarRef } from "../api/types";
import { victoryPortrait } from "./victoryPortrait";

const image: AvatarRef = {
  kind: "image",
  url: "https://assets.example/prefix/participants/participant-c/avatar.webp?example=1",
  alt: "改名済みの肖像",
  fallbackVariant: "cyan",
};

describe("victoryPortrait", () => {
  it("selects the transparent portrait by signed asset path after a rename", () => {
    expect(victoryPortrait(image)).toEqual({
      participant: "participant-c",
      avatar: {
        ...image,
        fallbackVariant: "lavender",
        url: expect.stringContaining("participant-c-cutout"),
      },
    });
  });

  it("preserves unfamiliar image paths and missing portraits", () => {
    const unknown = { ...image, url: "https://assets.example/other/avatar.webp" };
    const missing: AvatarRef = {
      kind: "placeholder",
      alt: "安倍晋三AIの肖像",
      fallbackVariant: "lavender",
    };
    expect(victoryPortrait(unknown)).toEqual({ avatar: unknown });
    expect(victoryPortrait(missing)).toEqual({ avatar: missing });
  });
});
