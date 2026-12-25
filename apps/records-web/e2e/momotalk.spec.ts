import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

import type { MomotalkImage, MomotalkMessage } from "../src/api/momotalk";
import type { AvatarRef, ParticipantSlot, ParticipantSummary } from "../src/api/types";

const roomId = "a".repeat(43);
const week = {
  weekId: "2026-09-13",
  periodStart: "2026-09-06T09:00:00Z",
  periodEnd: "2026-09-13T09:00:00Z",
  publishAt: "2026-09-13T11:00:00Z",
};
const previousWeek = {
  weekId: "2026-09-06",
  periodStart: "2026-08-30T09:00:00Z",
  periodEnd: "2026-09-06T09:00:00Z",
  publishAt: "2026-09-06T11:00:00Z",
};
const avatar = (name: string, variant: AvatarRef["fallbackVariant"] = "cyan"): AvatarRef => ({
  kind: "placeholder",
  url: null,
  alt: `${name}のアバター`,
  fallbackVariant: variant,
});
const room = {
  roomId,
  requester: { displayName: "散歩好きの先生", avatar: avatar("先生") },
  questionCount: 2,
  state: "ready",
};
const participants = [
  { slot: "participant-a", displayName: "アロナ", avatar: avatar("アロナ") },
  { slot: "participant-b", displayName: "プラナ", avatar: avatar("プラナ", "pink") },
  { slot: "participant-c", displayName: "安倍晋三AI", avatar: avatar("安倍晋三AI", "lavender") },
] satisfies ParticipantSummary[];
// Fictional visual-QA content, not provider output or real requester data.
const lines = [
  [0, "先生、今週も秋のお散歩の話をしてくれましたね！一緒に落ち葉を集めたいです。"],
  [1, "はい。ですが、帰り道のおやつを先に決めていたのはアロナ先輩です。"],
  [0, "えへへ……それもお散歩の楽しみですよ！"],
  [2, "まさに、食欲と芸術の連立であります。私は焼き芋を推したい。"],
  [1, "連立にするほど対立していません。"],
  [2, "そこはですね、あえて大きく構えることが大事なんです。"],
  [0, "ふふっ。先生が次はどんな話をしてくれるのか、楽しみです！"],
  [2, "質問が届くと、今週も元気そうだなと感じますね。"],
  [1, "……私も。次のお話、待っています。"],
] as const;
const messages = lines.map(([slot, text], index) => ({
  id: index + 1,
  participant: participants[slot].slot,
  text,
}));

async function setup(
  page: Page,
  availableWeeks = [week],
  images: readonly MomotalkImage[] = [
    {
      participant: "participant-a",
      mood: "happy",
      subjects: [
        { participant: "participant-a", mood: "happy" },
        { participant: "participant-b", mood: "happy" },
        { participant: "participant-c", mood: "neutral" },
      ],
      animated: false,
      state: "ready",
      url: "/test-selfie.svg",
      thumbnailUrl: "/test-selfie.svg",
      downloadUrl: "/test-selfie.svg?download=1",
    },
  ],
  posts: readonly MomotalkMessage[] = messages,
) {
  for (const participant of participants) {
    participant.avatar = {
      ...participant.avatar,
      kind: "image",
      url: `/test-${participant.slot}.webp`,
    };
    await page.route(`**/test-${participant.slot}.webp`, (route) =>
      route.fulfill({
        path: fileURLToPath(
          new URL(`../scripts/og-image-assets/${participant.slot}.webp`, import.meta.url),
        ),
        contentType: "image/webp",
      }),
    );
  }
  await page.route("**/api/v1/session?*", (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        authenticated: true,
        isAdmin: false,
        user: { displayName: "閲覧者", avatar: avatar("閲覧者") },
        csrfToken: "test-csrf",
      },
    }),
  );
  await page.route("**/api/v1/momotalk/weeks?*", (route) =>
    route.fulfill({ json: { schemaVersion: 1, weeks: availableWeeks, nextCursor: null } }),
  );
  for (const availableWeek of availableWeeks) {
    await page.route(`**/api/v1/momotalk/weeks/${availableWeek.weekId}/rooms?*`, (route) =>
      route.fulfill({
        json: { schemaVersion: 1, week: availableWeek, rooms: [room], nextCursor: null },
      }),
    );
  }
  await page.route(
    `**/api/v1/momotalk/weeks/${week.weekId}/rooms/${roomId}?contract=momotalk-room-v4`,
    (route) =>
      route.fulfill({
        json: {
          schemaVersion: 1,
          week,
          room,
          participants,
          affectionLeader: images.length === 1 ? "participant-b" : null,
          messages: posts,
          images,
        },
      }),
  );
  await page.route("**/test-selfie*.svg*", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: route.request().url().includes("-group")
        ? '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="480"><rect width="320" height="480" fill="#dff8fc"/><path d="M25 340v-75a50 50 0 0 1 100 0v75" fill="#8ad6e5"/><path d="M110 340v-75a50 50 0 0 1 100 0v75" fill="#edafce"/><path d="M195 340v-75a50 50 0 0 1 100 0v75" fill="#c6b4ec"/><circle cx="75" cy="180" r="43" fill="#8ad6e5"/><circle cx="160" cy="180" r="43" fill="#edafce"/><circle cx="245" cy="180" r="43" fill="#c6b4ec"/><path d="M60 188q15 18 30 0m55 10q15-18 30 0m55-10q15 18 30 0" fill="none" stroke="#183751" stroke-width="3"/><text x="160" y="400" text-anchor="middle" fill="#183751">SAMPLE SELFIE</text></svg>'
        : '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="480"><rect width="320" height="480" fill="#dff8fc"/><circle cx="160" cy="175" r="70" fill="#8ad6e5"/><text x="160" y="330" text-anchor="middle" fill="#183751">TEST IMAGE</text></svg>',
    }),
  );
  await page.goto("/momotalk");
  await page.getByRole("button", { name: /散歩好きの先生/ }).click();
}

test("replays on opening, supports skip and image save, with accessible responsive layout", async ({
  page,
}) => {
  await setup(page);
  const posts = page.getByRole("list", { name: "チャットの発言" }).getByRole("listitem");
  await expect(posts).toHaveCount(0);
  await page.getByRole("button", { name: "すべて表示" }).click();
  await expect(posts).toHaveCount(10); // Nine text posts followed by one image.
  await expect(page.getByRole("button", { name: "もう一度再生" })).toBeVisible();
  await expect(page.locator("body")).toHaveJSProperty(
    "scrollWidth",
    await page.locator("body").evaluate((el) => el.clientWidth),
  );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await posts.first().scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: /タップして拡大・保存/ }).click();
  const imageDialog = page.getByRole("dialog");
  await expect(imageDialog).toBeVisible();
  await expect(imageDialog).toHaveAttribute("data-pointer-entry", "true");
  await expect(imageDialog).toHaveCSS("transition-duration", "0.25s, 0.25s");
  await expect(page.getByRole("link", { name: "画像を保存" })).toHaveAttribute(
    "href",
    /download=1/,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /タップして拡大・保存/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(imageDialog).toHaveAttribute("data-pointer-entry", "false");
  await expect(imageDialog).toHaveCSS("transition-duration", "0s");
  await page.keyboard.press("Escape");
  await expect(imageDialog).toHaveCount(0);
  await page.getByRole("button", { name: "もう一度再生" }).click();
  await expect(posts).toHaveCount(0);
});

test("keeps all qualifying people and their expressions in one selfie", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const image: MomotalkImage = {
    participant: "participant-a",
    mood: "happy",
    animated: false,
    state: "ready",
    subjects: [
      { participant: "participant-a", mood: "happy" },
      { participant: "participant-b", mood: "unhappy" },
      { participant: "participant-c", mood: "happy" },
    ],
    url: "/test-selfie-group.svg",
    thumbnailUrl: "/test-selfie-group.svg",
    downloadUrl: "/test-selfie-group.svg?download=1",
  };
  await setup(page, [week], [image]);
  const posts = page.getByRole("list", { name: "チャットの発言" }).getByRole("listitem");
  await expect(posts).toHaveCount(10);
  const trigger = page.getByRole("button", {
    name: "アロナ・プラナ・安倍晋三AIの自撮り（AI生成） タップして拡大・保存",
  });
  await expect(page.getByRole("button", { name: /タップして拡大・保存/ })).toHaveCount(1);
  const photo = page.getByRole("figure");
  async function expectSubjects() {
    await expect(photo.getByRole("term")).toHaveText(["アロナ", "プラナ", "安倍晋三AI"]);
    await expect(photo.getByRole("definition")).toHaveText(["楽しそう", "嫌そう", "楽しそう"]);
    for (const detail of await photo.locator("dt, dd").all()) await expect(detail).toBeVisible();
  }
  await expectSubjects();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "モモトークの画像" });
  await expect(dialog.getByRole("img")).toHaveAttribute("src", image.url!);
  await expect(dialog.getByRole("button", { name: /アニメーションを(再生|停止)/ })).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "画像を保存" })).toHaveAttribute(
    "href",
    image.downloadUrl!,
  );
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect(trigger).toBeFocused();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  for (const state of ["failed", "pending"] as const) {
    await page.route(
      `**/api/v1/momotalk/weeks/${week.weekId}/rooms/${roomId}?contract=momotalk-room-v4`,
      (route) =>
        route.fulfill({
          json: {
            schemaVersion: 1,
            week,
            room,
            participants,
            affectionLeader: "participant-a",
            messages,
            images: [{ ...image, state, url: null, thumbnailUrl: null, downloadUrl: null }],
          },
        }),
    );
    await page.reload();
    await page.getByRole("button", { name: /散歩好きの先生/ }).click();
    await expect(posts).toHaveCount(10);
    await expect(
      page.getByText(state === "failed" ? "画像を生成できませんでした" : "画像を準備しています"),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /タップして拡大・保存/ })).toHaveCount(0);
    await expectSubjects();
  }
});

test("opens the animated selfie with the motion preference and can start or stop it", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const image: MomotalkImage = {
    participant: "participant-a",
    mood: "neutral",
    subjects: [
      { participant: "participant-a", mood: "neutral" },
      { participant: "participant-b", mood: "unhappy" },
      { participant: "participant-c", mood: "happy" },
    ],
    animated: true,
    state: "ready",
    url: "/test-selfie.gif",
    thumbnailUrl: "/test-selfie-group.svg",
    downloadUrl: "/test-selfie.gif?download=1",
  };
  let gifRequests = 0;
  await page.route("**/test-selfie.gif*", (route) => {
    gifRequests++;
    return route.fulfill({
      contentType: "image/gif",
      body: Buffer.from(
        "R0lGODlhEAAYAIEAAIrW5SAoWQAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAMgAAACwAAAAAEAAYAAAINAABCBxIsKDBgwgTKlzIsKHDhxAdBpgYYCFFigkvXkSoEePBjhM5gsyo0aLHiChTqly5MiAAIfkEATIAAgAsBAAJAAgACACB+7i+itblAAAAAAAACBkABQgAQBCAwIEFCSJMyLChw4cLCx5MKDAgADs=",
        "base64",
      ),
    });
  });
  await setup(page, [week], [image]);
  const trigger = page.getByRole("button", { name: /タップして拡大・保存/ });
  await expect(trigger.getByRole("img")).toHaveAttribute("src", image.thumbnailUrl!);
  const photo = page.getByRole("figure");
  await expect(photo.getByRole("term")).toHaveText(["アロナ", "プラナ", "安倍晋三AI"]);
  await expect(photo.getByRole("definition")).toHaveText(["自然体", "嫌そう", "楽しそう"]);
  for (const detail of await photo.locator("dt, dd").all()) await expect(detail).toBeVisible();
  await trigger.click();

  const dialog = page.getByRole("dialog", { name: "モモトークの画像" });
  const artwork = dialog.getByRole("img");
  await expect(artwork).toHaveAttribute("src", image.thumbnailUrl!);
  expect(gifRequests).toBe(0);
  await expect(dialog.getByRole("link", { name: "画像を保存" })).toHaveAttribute(
    "href",
    image.downloadUrl!,
  );
  await dialog.getByRole("button", { name: "アニメーションを再生" }).click();
  await expect(artwork).toHaveAttribute("src", image.url!);
  await expect(artwork).toHaveJSProperty("naturalWidth", 16);
  await dialog.getByRole("button", { name: "アニメーションを停止" }).click();
  await expect(artwork).toHaveAttribute("src", image.thumbnailUrl!);
  await dialog.getByRole("button", { name: "閉じる" }).click();

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "もう一度再生" }).click();
  await page.getByRole("button", { name: "すべて表示" }).click();
  await trigger.click();
  await expect(artwork).toHaveAttribute("src", image.url!);
  await expect(dialog.getByRole("button", { name: "アニメーションを停止" })).toBeVisible();
});

test("preserves both old single-person photos and their own save targets @desktop", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const images: MomotalkImage[] = participants.slice(0, 2).map((person, index) => {
    const participant = person.slot as MomotalkImage["participant"];
    const mood = index === 0 ? "happy" : "unhappy";
    return {
      participant,
      mood,
      subjects: [{ participant, mood }],
      animated: false,
      state: "ready",
      url: `/test-selfie-${participant}.svg`,
      thumbnailUrl: `/test-selfie-${participant}.svg`,
      downloadUrl: `/test-selfie-${participant}.svg?download=1`,
    };
  });
  await setup(page, [week], images);
  await expect(
    page.getByRole("list", { name: "チャットの発言" }).getByRole("listitem"),
  ).toHaveCount(11);
  await expect(page.getByRole("img", { name: /集計時に親愛度/ })).toHaveCount(0);
  for (const [index, participant] of participants.slice(0, 2).entries()) {
    await page
      .getByRole("button", {
        name: `${participant.displayName}の自撮り（AI生成） タップして拡大・保存`,
      })
      .click();
    const dialog = page.getByRole("dialog", { name: "モモトークの画像" });
    await expect(dialog.getByRole("img")).toHaveAttribute("src", images[index]!.url!);
    await expect(dialog.getByRole("link", { name: "画像を保存" })).toHaveAttribute(
      "href",
      images[index]!.downloadUrl!,
    );
    await dialog.getByRole("button", { name: "閉じる" }).click();
  }
});

test("the portrait follows the frozen leader for the selected week and requester", async ({
  page,
  isMobile,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setup(page, [week, previousWeek]);
  const portrait = page.getByRole("img", { name: /集計時に親愛度/ });
  const expectLeader = async (name: string, slot: ParticipantSlot) => {
    await expect(portrait).toHaveAccessibleName(new RegExp(name));
    await expect(portrait).toHaveAttribute("data-participant", slot);
    // In reduced motion reading starts at the top, with the portrait next to the last post.
    await portrait.scrollIntoViewIfNeeded();
    await expect(portrait).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() => portrait.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
  };
  // The first photo subject and first speaker are both Arona.
  await expectLeader("プラナ", "participant-b");
  const firstSrc = await portrait.getAttribute("src");
  const quietRoom = {
    ...room,
    roomId: "z".repeat(43),
    requester: { ...room.requester, displayName: "読書好きの先生" },
    questionCount: 0,
  };
  const path = `**/api/v1/momotalk/weeks/${previousWeek.weekId}/rooms`;
  await page.route(`${path}?*`, (route) =>
    route.fulfill({
      json: { schemaVersion: 1, week: previousWeek, rooms: [room, quietRoom], nextCursor: null },
    }),
  );
  for (const target of [room, quietRoom]) {
    await page.route(`${path}/${target.roomId}?contract=momotalk-room-v4`, (route) =>
      route.fulfill({
        json: {
          schemaVersion: 1,
          week: previousWeek,
          room: target,
          participants,
          messages,
          images: [],
          affectionLeader: target === quietRoom ? "participant-c" : "participant-a",
        },
      }),
    );
  }
  await page.getByRole("button", { name: /今週とこれまで/ }).click();
  await page.getByRole("button", { name: "2026年9月6日の週", exact: true }).click();
  await expect(portrait).toHaveCount(0);
  await page.getByRole("button", { name: /散歩好きの先生/ }).click();
  await expectLeader("アロナ", "participant-a");
  const previousSrc = await portrait.getAttribute("src");
  if (isMobile) await page.getByRole("button", { name: "一覧へ戻る" }).click();
  await page.getByRole("button", { name: /読書好きの先生/ }).click();
  await expectLeader("安倍晋三AI", "participant-c");
  expect(new Set([firstSrc, previousSrc, await portrait.getAttribute("src")]).size).toBe(3);
  await expect(page.getByRole("figure")).toHaveCount(0);
});

test("reduced motion reveals all messages immediately and dark mode remains readable", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await setup(page);
  await expect(
    page.getByRole("list", { name: "チャットの発言" }).getByRole("listitem"),
  ).toHaveCount(10);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  const body = page.getByRole("region", { name: "会話本文" });
  const portrait = page.getByRole("img", { name: /集計時に親愛度/ });
  await expect(portrait).toBeVisible();
  expect(await body.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.getByRole("button", { name: "もう一度再生" })).toBeVisible();
  await expect(portrait).toBeVisible();
});

test("week menu is readable and switches weeks with keyboard and touch", async ({ page }) => {
  await setup(page, [week, previousWeek]);
  const trigger = page.getByRole("button", { name: "今週とこれまでの会話 2026年9月13日の週" });
  await trigger.click();
  const current = page.getByRole("button", { name: "2026年9月13日の週 最新" });
  const previous = page.getByRole("button", { name: "2026年9月6日の週", exact: true });
  await expect(current).toHaveAttribute("aria-current", "true");
  await expect(previous).toBeVisible();
  await expect(page.locator("#momotalk-week-menu")).toHaveCSS("opacity", "1");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.keyboard.press("ArrowDown");
  await expect(previous).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "今週とこれまでの会話 2026年9月6日の週" }),
  ).toBeFocused();
  await expect(page.locator('[data-room-open="false"]')).toBeVisible();

  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("button", { name: "今週とこれまでの会話 2026年9月6日の週" }).click();
  await expect(previous).toHaveAttribute("aria-current", "true");
  await expect(page.locator("#momotalk-week-menu")).toHaveCSS("opacity", "1");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  const menuBox = await page.locator("#momotalk-week-menu").boundingBox();
  expect(menuBox).not.toBeNull();
  expect(menuBox!.x).toBeGreaterThanOrEqual(0);
  expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(320);
  await page.keyboard.press("Escape");
  await expect(previous).toBeHidden();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#momotalk-week-menu")).toHaveCSS("transition-duration", "0s");
  await page.keyboard.press("Escape");
});

test("loads earlier weeks from within the week menu @desktop", async ({ page }) => {
  await setup(page);
  await page.route("**/api/v1/momotalk/weeks?*", (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    return route.fulfill({
      json: {
        schemaVersion: 1,
        weeks: cursor ? [previousWeek] : [week],
        nextCursor: cursor ? null : "older",
      },
    });
  });
  await page.reload();
  await page.getByRole("button", { name: "今週とこれまでの会話 2026年9月13日の週" }).click();
  await page.getByRole("button", { name: "以前の週を読み込む" }).click();
  await expect(page.getByRole("button", { name: "2026年9月6日の週", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "以前の週を読み込む" })).toHaveCount(0);
});

for (const boundary of ["rooms", "room"] as const) {
  test(`${boundary} retry preserves the open conversation and only retries its own request @desktop`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.install();
    await setup(page);
    const posts = page.getByRole("list", { name: "チャットの発言" }).getByRole("listitem");
    await expect(posts).toHaveCount(10);
    const counts = { weeks: 0, rooms: 0, room: 0 };
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith(`/rooms/${roomId}`)) counts.room++;
      else if (path.endsWith("/rooms")) counts.rooms++;
      else if (path.endsWith("/momotalk/weeks")) counts.weeks++;
    });
    let failed = true;
    const pattern =
      boundary === "rooms"
        ? `**/api/v1/momotalk/weeks/${week.weekId}/rooms?*`
        : `**/api/v1/momotalk/weeks/${week.weekId}/rooms/${roomId}?contract=momotalk-room-v4`;
    await page.route(pattern, (route) => (failed ? route.abort("failed") : route.fallback()));
    await page.clock.fastForward(60_001);
    await expect(
      page.getByRole("heading", {
        name: boundary === "rooms" ? "質問者一覧を読み込めません" : "会話を読み込めません",
      }),
    ).toBeVisible();
    await expect(posts).toHaveCount(10);
    const before = { ...counts };
    failed = false;
    await page.getByRole("alert").getByRole("button", { name: "もう一度試す" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(posts).toHaveCount(10);
    expect(counts).toEqual({ ...before, [boundary]: before[boundary] + 1 });
  });
}

test("earlier-week failure keeps the selected conversation and retries only that page @desktop", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setup(page);
  let failed = true;
  let olderCalls = 0;
  await page.route("**/api/v1/momotalk/weeks?*", (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (cursor) {
      olderCalls++;
      if (failed) return route.abort("failed");
    }
    return route.fulfill({
      json: {
        schemaVersion: 1,
        weeks: cursor ? [previousWeek] : [week],
        nextCursor: cursor ? null : "older",
      },
    });
  });
  await page.reload();
  await page.getByRole("button", { name: /散歩好きの先生/ }).click();
  const posts = page.getByRole("list", { name: "チャットの発言" }).getByRole("listitem");
  await expect(posts).toHaveCount(10);
  await page.getByRole("button", { name: "今週とこれまでの会話 2026年9月13日の週" }).click();
  await page.getByRole("button", { name: "以前の週を読み込む" }).click();
  await expect(page.getByRole("alert")).toContainText("以前の週を読み込めませんでした");
  expect(olderCalls).toBe(1);
  failed = false;
  await page.getByRole("button", { name: "以前の週をもう一度読み込む" }).click();
  await expect(page.getByRole("button", { name: "2026年9月6日の週", exact: true })).toBeVisible();
  expect(olderCalls).toBe(2);
  await page.keyboard.press("Escape");
  await expect(posts).toHaveCount(10);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

function visibleMessage(bubble: HTMLElement) {
  const box = bubble.getBoundingClientRect();
  const node = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT).nextNode();
  // Custom highlights affect painted text, not innerText. The fallback hides its suffix with visibility.
  const unread = CSS.highlights?.get("momotalk-unread")?.values().next().value;
  const masked =
    unread &&
    node &&
    unread.startContainer === node &&
    unread.endOffset === node.textContent?.length &&
    getComputedStyle(node.parentElement!, "::highlight(momotalk-unread)").color ===
      "rgba(0, 0, 0, 0)";
  const visible = masked ? node.textContent!.slice(0, unread.startOffset) : bubble.innerText;
  const range = document.createRange();
  const positions = [];
  if (node) {
    for (const { index, segment } of new Intl.Segmenter("ja").segment(visible)) {
      range.setStart(node, index);
      range.setEnd(node, index + segment.length);
      const rect = range.getBoundingClientRect();
      if (rect.top >= box.bottom) throw new Error("A visible grapheme was clipped by the bubble");
      positions.push([Math.round(rect.left - box.left), Math.round(rect.top - box.top)]);
    }
  }
  return { visible, positions, height: box.height };
}

test("revealing a Japanese message keeps every visible grapheme on its final line", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1920, height: 1080 },
  );
  const text =
    "雨上がりの道は、静かでいいですね。ただ、次の週末に出かけるなら、忘れずに青い傘を持っていきましょう。水たまりに空が映りますよ。🌦️";
  await page.clock.install();
  await setup(page, [week], [], [{ ...messages[0], text }, ...messages.slice(1)]);
  const first = page.getByRole("list", { name: "チャットの発言" }).locator("li p").first();
  await first.waitFor();
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 150));
  await page.evaluate(() => document.fonts.ready);

  const read = () => first.evaluate(visibleMessage);
  const frames = [];
  for (let step = 0; step < 90; step++) {
    await page.clock.runFor(35);
    const frame = await read();
    if (frame.visible) frames.push(frame);
    if (frame.visible === text) break;
  }
  expect(frames.length).toBeGreaterThan(40);
  expect(frames.at(-1)?.visible).toBe(text);
  await page.clock.runFor(700);
  await expect(
    page
      .getByRole("list", { name: "チャットの発言" })
      .getByRole("listitem")
      .filter({ hasText: text }),
  ).toBeVisible();
  const final = await read();
  expect(frames[0].height).toBeLessThan(final.height);
  for (const frame of frames) {
    expect(frame.positions, frame.visible).toEqual(
      final.positions.slice(0, frame.positions.length),
    );
  }
});

test("pause, resume and skip keep the same week, speaker and reading controls", async ({
  page,
}) => {
  await page.clock.install();
  await setup(page);
  const transcript = page.getByRole("region", { name: "会話本文" });
  const posts = page.getByRole("list", { name: "チャットの発言" }).getByRole("listitem");
  const first = transcript.locator("li p").first();
  await expect.poll(async () => (await first.evaluate(visibleMessage)).visible).toContain("先生、");
  await page.getByRole("button", { name: "一時停止" }).click();
  const paused = await first.evaluate(visibleMessage);
  expect(paused.visible).not.toContain(lines[0][1]);
  await page.clock.runFor(3500);
  expect(await first.evaluate(visibleMessage)).toEqual(paused);
  await expect(page.getByText(/一時停止中/)).toBeVisible();
  await page.getByRole("button", { name: /今週とこれまで/ }).click();
  await page.getByRole("button", { name: "2026年9月13日の週 最新" }).click();
  await expect(page.getByRole("button", { name: "再生を再開" })).toBeVisible();
  expect(await first.evaluate(visibleMessage)).toEqual(paused);
  await page.getByRole("button", { name: "再生を再開" }).click();
  await page.clock.runFor(3200);
  await expect(posts.first()).toContainText(lines[0][1]);
  await page.getByRole("button", { name: "すべて表示" }).click();
  await expect(posts).toHaveCount(10);
  await expect(page.getByText("発言 9件")).toBeVisible();
  await expect(page.getByText(/再生中|一時停止中/)).toHaveCount(0);
});

test("reading earlier posts suspends automatic scrolling even as the photo arrives @mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.clock.install();
  await setup(page);
  const body = page.getByRole("region", { name: "会話本文" });
  await page.getByRole("button", { name: "一時停止" }).waitFor();
  const jump = page.getByRole("button", { name: "会話の冒頭へ" });
  await expect
    .poll(
      async () => {
        await page.clock.runFor(1000);
        return jump.isVisible();
      },
      { intervals: [50], timeout: 10_000 },
    )
    .toBe(true);
  await body.evaluate((el) => (el.scrollTop = 0));
  const follow = page.getByRole("button", { name: "会話の末尾へ" });
  await expect(follow).toBeVisible();
  await page.getByRole("button", { name: "すべて表示" }).click();
  await expect(page.getByRole("figure")).toBeAttached();
  await expect(body).toHaveJSProperty("scrollTop", 0);
  await follow.click();
  await expect(page.getByRole("button", { name: /タップして拡大/ })).toBeInViewport();
});

test("fits the narrow reading area above navigation and returns focus to the selected requester @mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await page.getByRole("button", { name: "すべて表示" }).click();
  const body = page.getByRole("region", { name: "会話本文" });
  const bottomGap = () =>
    body.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop);
  const photo = page.getByRole("button", { name: /タップして拡大/ });
  await expect(photo.getByRole("img")).toHaveJSProperty("naturalWidth", 320);
  await expect.poll(bottomGap).toBeLessThan(2);
  await expect(photo).toBeInViewport({ ratio: 1 });
  const leader = page.getByRole("img", { name: /集計時に親愛度/ });
  expect(await leader.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
    await photo.evaluate((el) => el.closest("figure")!.getBoundingClientRect().bottom),
  );
  await expect(leader).toBeInViewport({ ratio: 1 });
  expect(await leader.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await body.evaluate((el) => el.getBoundingClientRect().bottom),
  );
  const nav = page.getByRole("navigation", { name: "モバイルナビゲーション" });
  expect(await body.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await nav.evaluate((el) => el.getBoundingClientRect().top),
  );
  await page.getByRole("button", { name: "会話の冒頭へ" }).click();
  await expect(body).toBeFocused();
  await expect(body).toHaveJSProperty("scrollTop", 0);
  await page.getByRole("button", { name: "会話の末尾へ" }).click();
  await expect.poll(bottomGap).toBeLessThan(2);
  await page.getByRole("button", { name: "一覧へ戻る" }).click();
  await expect(page.getByRole("button", { name: /散歩好きの先生/ })).toBeFocused();
});

test("wide panes pair the last photograph with the affection leader and reflow at enlarged text @desktop", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await setup(page);
  const transcript = page.getByRole("region", { name: "会話本文" });
  const photo = page.getByRole("figure");
  const posts = page.getByRole("list", { name: "チャットの発言" }).getByRole("listitem");
  await expect(posts).toHaveCount(10);
  for (const [width, height] of [
    [1920, 1080],
    [2560, 1440],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(transcript).toHaveJSProperty("scrollTop", 0);
    await expect(photo).toBeInViewport({ ratio: 1 });
    const portrait = page.getByRole("img", { name: /集計時に親愛度/ });
    await expect(portrait).toBeInViewport({ ratio: 1 });
    const photoBox = await photo.evaluate((el) => el.getBoundingClientRect().toJSON());
    const leaderBox = await portrait.evaluate((el) => el.getBoundingClientRect().toJSON());
    const lastBox = await posts
      .nth(8)
      .locator("p")
      .evaluate((el) => el.getBoundingClientRect().toJSON());
    expect(photoBox.top).toBeGreaterThan(lastBox.bottom);
    expect(Math.abs(photoBox.left - lastBox.left)).toBeLessThan(1);
    expect(leaderBox.left).toBeGreaterThan(photoBox.right);
    expect(leaderBox.top).toBeGreaterThanOrEqual(photoBox.top);
    expect(leaderBox.bottom).toBeLessThan(photoBox.bottom);
    expect(await transcript.evaluate((el) => el.clientHeight)).toBeGreaterThan(height * 0.75);
    expect(await page.locator("main").evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  }
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await photo.scrollIntoViewIfNeeded();
  expect(await photo.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
    await posts.nth(8).evaluate((el) => el.getBoundingClientRect().bottom),
  );
  for (const region of [page.locator("body"), transcript, photo]) {
    expect(await region.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
});

test("the leader arrives with the last photo and two hearts rise only on normal completion", async ({
  page,
}) => {
  await page.clock.install();
  await setup(
    page,
    [week],
    undefined,
    messages.map((post) => ({ ...post, text: "はい。" })),
  );
  // A late, high-resolution image must not resize the grid or displace the portrait.
  const thumbnail = Promise.withResolvers<void>();
  await page.route(
    "**/test-selfie.svg",
    async (route) => {
      await thumbnail.promise;
      await route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><rect width="1024" height="1536" fill="#dff8fc"/></svg>',
      });
    },
    { times: 1 },
  );
  const transcript = page.getByRole("list", { name: "チャットの発言" });
  const portrait = page.getByRole("img", { name: /集計時に親愛度/ });
  const photo = page.getByRole("figure");
  await transcript.evaluate((el) => {
    const report = () => {
      const leader = el.querySelector('img[alt*="集計時に親愛度"]');
      const image = el.querySelector("figure");
      if (
        Boolean(leader) !== Boolean(image) ||
        (leader && el.querySelectorAll("li[data-participant]:not([aria-hidden=true])").length !== 9)
      )
        el.dataset.early = "true";
    };
    report();
    new MutationObserver(report).observe(el, { childList: true, subtree: true });
    el.addEventListener("animationstart", (event) => {
      if (event.target instanceof SVGPathElement)
        el.dataset.rises = String(Number(el.dataset.rises ?? 0) + 1);
    });
  });
  // Step across individual React commits so each effect has installed its next timer.
  const advance = async () => {
    await page.clock.fastForward(750);
    return transcript.getByRole("listitem").count();
  };
  await expect.poll(advance, { intervals: [20] }).toBeGreaterThan(1);
  await expect(portrait).toHaveCount(0);
  await expect(photo).toHaveCount(0);
  await expect.poll(advance, { intervals: [20] }).toBe(10);
  await expect(portrait).toBeInViewport({ ratio: 1 });
  await expect(photo).toBeVisible();
  await expect(transcript).not.toHaveAttribute("data-early", "true");
  await expect(transcript).toHaveAttribute("data-rises", "2");
  const restingPosition = await portrait.boundingBox();
  const reservedBox = await photo.boundingBox();
  thumbnail.resolve();
  await expect(photo.getByRole("img")).toHaveJSProperty("naturalHeight", 1536);
  expect(await photo.boundingBox()).toEqual(reservedBox);
  await expect
    .poll(() => transcript.evaluate((el) => el.getAnimations({ subtree: true }).length))
    .toBe(0);
  expect(await portrait.boundingBox()).toEqual(restingPosition);
  await page.getByRole("button", { name: "もう一度再生" }).click();
  await expect(portrait).toHaveCount(0);
  await page.getByRole("button", { name: "すべて表示" }).click();
  await expect(portrait).toBeVisible();
  expect(await transcript.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(transcript).toHaveAttribute("data-rises", "2");
});

test("finding people by name and switching order keep the current conversation @desktop", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await setup(page);
  await page.getByRole("button", { name: "一時停止" }).click();
  const roster = page.getByRole("complementary", { name: "質問者一覧" });
  const find = roster.getByRole("button", { name: "名前で探す" });
  await find.press("Enter");
  const field = roster.getByRole("searchbox", { name: "質問者名" });
  await expect(field).toBeFocused();
  await field.fill("海辺");
  await expect(roster.getByText("該当する質問者はいません。")).toBeVisible();
  await field.fill("先生");
  await expect(roster.getByRole("button", { name: /散歩好き/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await field.clear();
  await field.press("Escape");
  await expect(find).toBeFocused();
  await roster.getByRole("combobox").selectOption({ label: "質問数順" });
  await expect(page.getByRole("button", { name: "再生を再開" })).toBeVisible();
  await page.getByRole("button", { name: "モモトークの見方" }).click();
  await expect(page.getByRole("dialog", { name: "モモトークの見方" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "モモトークの見方" })).toBeFocused();
});
