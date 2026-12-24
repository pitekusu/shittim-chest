import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";

import { MemorialStationery } from "./MemorialStationery";

afterEach(cleanup);

it.each([
  ["participant-a", "アロナの栞です。", "アロナより", "アロナの栞です。"],
  ["participant-a", "また明日。\n\nアロナより", "アロナより", "また明日。"],
  ["participant-a", "先生へ\n　アロナ　\n", "アロナより", "先生へ"],
  ["participant-a", "また明日。\r\nアロナ　より", "アロナより", "また明日。"],
  ["participant-b", "プラナより先に着きました。", "プラナ", "プラナより先に着きました。"],
  ["participant-b", "また明日。\nプラナより", "プラナ", "また明日。"],
  ["participant-b", "寄せ書き\nアロナより\n\nプラナ", "プラナ", "寄せ書き\nアロナより"],
] as const)(
  "keeps the body and signs %s's letter once (%s)",
  (participant, narrative, sign, body) => {
    render(
      <MemorialStationery
        requesterName="先生"
        memory={{
          schemaVersion: 1,
          cycle: 1,
          participant,
          unlockedAt: "2026-09-03T01:00:00Z",
          generatedAt: "2026-09-03T01:05:00Z",
          image: {
            url: "https://example.invalid/letter.webp",
            width: 1920,
            height: 1080,
            alt: "記念画像",
          },
          narrative,
        }}
      />,
    );
    expect(screen.getAllByRole("paragraph").map((p) => p.textContent)).toEqual([body, sign]);
  },
);
