import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { GalleryCollectionCard, GalleryRosterEntry } from "../src/api/gallery";

const endpoint = "/api/v1/gallery";
const media = "https://gallery-media.example.test";
const thumbnailPath = fileURLToPath(
  new URL("../scripts/og-image-assets/participant-a.webp", import.meta.url),
);
// Pointer hit testing uses the decoded image bounds. Match the card size returned by the API.
const originalSize = { width: 1792, height: 828 };
const originalPath = fileURLToPath(
  new URL(
    "../../../src/shittim_chest/adapters/assets/student-gacha-moderation.png",
    import.meta.url,
  ),
);
const animatedImages = {
  gif: Buffer.from(
    "R0lGODlhCAAEAIEAAPXLmQAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAACAAEAAAIDAABCBxIsKDBgwQDAgAh+QQBFAABACwAAAAACAAEAIFvue8AAAAAAAAAAAAIDAABCBxIsKDBgwQDAgA7",
    "base64",
  ),
  apng: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAIAAAABAAAAAAAAAAAABEAZAAAlRJiLgAAABRJREFUeJxj/Hp6JgM2wIRVlCwJAOhiAmFFaNVGAAAAGmZjVEwAAAABAAAACAAAAAQAAAAAAAAAAAAEABkAAPpIawsAAAAYZmRBVAAAAAJ4nGNszqtmwAaYsIqSJQEAjVQBdH0SMnoAAAAASUVORK5CYII=",
    "base64",
  ),
};
const schoolLogo = `data:image/webp;base64,${readFileSync(new URL("../scripts/og-image-assets/participant-c.webp", import.meta.url)).toString("base64")}`;
const privateCache = { "cache-control": "private, no-store" };
const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  `img-src 'self' data: ${media}`,
  "object-src 'none'",
  "frame-ancestors 'none'",
  "script-src 'self'",
  "style-src 'self'",
].join("; ");
const collectors = {
  first: {
    id: "a".repeat(43),
    displayName: "春の先生",
    avatar: {
      kind: "image",
      url: `${media}/avatar.webp`,
      alt: "春の先生",
      fallbackVariant: "cyan",
    },
  },
  second: { id: "b".repeat(43), displayName: "秋の先生" },
} as const;

function studentId(index: number) {
  return index.toString(16).padStart(43, "a");
}

function cardFixture(index: number, count: number): GalleryCollectionCard {
  const selected = index === count - 1;
  return {
    cardId: index.toString(16).padStart(80, "g"),
    postedAt: new Date(Date.UTC(2026, 10, 14) - index * 60_000).toISOString(),
    performer: "participant-a",
    studentId: studentId(index),
    studentName: `生徒${index + 1}`,
    schoolName: selected ? "ゲヘナ学園" : "アビドス高等学校",
    rarity: selected ? 4 : index % 5 === 0 ? null : ([0, 1, 2, 3] as const)[index % 4]!,
    collector: selected ? collectors.second : collectors.first,
    isMine: selected,
    thumbnailReady: true,
  };
}

function rosterEntry(card: GalleryCollectionCard): GalleryRosterEntry {
  const rarity = card.rarity ?? 1;
  const secret = rarity === 0 || rarity === 4;
  return {
    studentId: card.studentId,
    studentName: secret ? null : card.studentName,
    schoolName: secret ? null : card.schoolName,
    rarity,
  };
}

async function mockGallery(
  page: Page,
  count: number,
  options: {
    readonly waitForSecondPage?: Promise<void>;
    readonly expireFirstOriginal?: boolean;
    readonly animatedCards?: readonly string[];
    readonly animationFormat?: keyof typeof animatedImages;
    readonly waitForAnimation?: Promise<void>;
    readonly waitForAnimationTicket?: Promise<void>;
    readonly cards?: () => readonly GalleryCollectionCard[];
    readonly roster?: readonly GalleryRosterEntry[];
  } = {},
) {
  const cards = Array.from({ length: count }, (_, index) => cardFixture(index, count));
  const currentCards = () => options.cards?.() ?? cards;
  const animationFormat = options.animationFormat ?? "gif";
  const requests = {
    pages: [] as number[],
    details: [] as string[],
    originals: [] as string[],
    png: [] as string[],
    animations: [] as string[],
    thumbnails: [] as string[],
  };
  const tickets = new Map<string, number>();
  const expiresAt = () => new Date(Date.now() + 300_000).toISOString();
  await page.route("**/api/v1/session?*", (route) =>
    route.fulfill({
      json: {
        schemaVersion: 1,
        authenticated: true,
        isAdmin: false,
        user: {
          displayName: "閲覧者",
          avatar: { kind: "placeholder", url: null, alt: "閲覧者", fallbackVariant: "cyan" },
        },
        csrfToken: "gallery-test-session",
      },
    }),
  );
  await page.route(
    (url) => url.pathname === endpoint || url.pathname.startsWith(`${endpoint}/`),
    async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === `${endpoint}/school-logos`) {
        await route.fulfill({
          headers: privateCache,
          json: {
            schemaVersion: 1,
            logos: { アビドス高等学校: schoolLogo, ゲヘナ学園: schoolLogo },
          },
        });
      } else if (url.pathname === `${endpoint}/roster`) {
        await route.fulfill({
          headers: privateCache,
          json: { schemaVersion: 1, items: options.roster ?? cards.map(rosterEntry) },
        });
      } else if (url.pathname === endpoint) {
        expect(url.searchParams.get("contract")).toBe("gallery-collection-v1");
        const start = Number(url.searchParams.get("cursor") ?? "0");
        requests.pages.push(start);
        if (start === 100) await options.waitForSecondPage;
        const visibleCards = currentCards();
        await route.fulfill({
          headers: privateCache,
          json: {
            schemaVersion: 1,
            contract: "gallery-collection-v1",
            items: visibleCards.slice(start, start + 100),
            nextCursor: start + 100 < visibleCards.length ? String(start + 100) : null,
          },
        });
      } else if (url.pathname === `${endpoint}/thumbnails`) {
        await route.fulfill({
          headers: privateCache,
          json: {
            schemaVersion: 1,
            items: (url.searchParams.get("ids") ?? "").split(",").map((cardId) => ({
              cardId,
              url: `${media}/thumbnails/${cardId}.webp`,
              expiresAt: expiresAt(),
            })),
          },
        });
      } else {
        const [id, variant] = url.pathname.slice(endpoint.length + 1).split("/");
        const collectionCard = currentCards().find((item) => item.cardId === id);
        if (!id || !collectionCard) {
          await route.fulfill({
            status: 404,
            json: { error: { code: "CARD_NOT_FOUND", message: "Not found", requestId: "fixture" } },
          });
        } else if (variant === "original") {
          requests.originals.push(id);
          const ticket = (tickets.get(id) ?? 0) + 1;
          tickets.set(id, ticket);
          const format = options.animatedCards?.includes(id) ? animationFormat : "png";
          if (format !== "png") await options.waitForAnimationTicket;
          await route.fulfill({
            headers: privateCache,
            json: {
              schemaVersion: 1,
              url: `${media}/originals/${id}.${format}?ticket=${ticket}`,
              expiresAt: expiresAt(),
            },
          });
        } else {
          requests.details.push(id);
          const { studentId: _studentId, ...card } = collectionCard;
          await route.fulfill({
            headers: privateCache,
            json: { schemaVersion: 1, card, ...originalSize },
          });
        }
      }
    },
  );
  await page.route(`${media}/thumbnails/**`, (route) => {
    requests.thumbnails.push(new URL(route.request().url()).pathname);
    return route.fulfill({ path: thumbnailPath, contentType: "image/webp", headers: privateCache });
  });
  await page.route(`${media}/avatar.webp`, (route) =>
    route.fulfill({ path: thumbnailPath, contentType: "image/webp", headers: privateCache }),
  );
  await page.route(`${media}/originals/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(`.${animationFormat}`)) {
      requests.animations.push(`${url.pathname}${url.search}`);
      await options.waitForAnimation;
      return route.fulfill({
        body: animatedImages[animationFormat],
        contentType: `image/${animationFormat}`,
        headers: privateCache,
      });
    }
    requests.png.push(`${url.pathname}${url.search}`);
    if (options.expireFirstOriginal && url.searchParams.get("ticket") === "1") {
      return route.fulfill({ status: 403, headers: privateCache });
    }
    return route.fulfill({ path: originalPath, contentType: "image/png", headers: privateCache });
  });
  await page.route(
    (url) => /^\/gallery(?:\/[^/]+)?$/u.test(url.pathname),
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: { ...response.headers(), "content-security-policy": csp },
      });
    },
  );
  return { cards, requests };
}

test("keeps the display and sort when clearing filters and returning from a card", async ({
  page,
}) => {
  const blocked: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/iu.test(message.text())) blocked.push(message.type());
  });
  await mockGallery(page, 8);
  await page.goto("/gallery");
  const list = page.getByRole("list", { name: "生徒図鑑" });
  const search = page.getByRole("searchbox", { name: "生徒名" });
  const compact = page.getByRole("button", { name: "リスト表示" });
  const firstSlot = list.getByRole("listitem").first();
  const popup = page.locator("[data-select-popup]:visible");
  await expect(firstSlot).toHaveAttribute("aria-setsize", "8");
  await expect(compact).toHaveAttribute("aria-pressed", "false");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await compact.click();
  await expect(compact).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/view=list/u);
  const sort = page.getByRole("combobox", { name: "並べ替え" });
  await sort.click();
  await page.getByRole("option", { name: "初回獲得日が新しい順" }).click();
  await search.fill("生徒2");
  await expect(list.getByRole("link")).toHaveCount(1);
  await expect(sort).toContainText("初回獲得日が新しい順");
  await expect(page.getByText("1人が該当")).toBeVisible();
  const link = list.getByRole("link", { name: /生徒2/u });
  await expect(link).toHaveAccessibleDescription(
    /アビドス高等学校 着用者 アロナ 獲得者 春の先生 2026\/11\/14/u,
  );
  await expect(link).toHaveAttribute("aria-haspopup", "dialog");
  // Measure contrast after the sort popup's exit transition has finished.
  await expect(popup).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await link.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("アロナ（生徒2）");
  await expect(dialog).toHaveCSS("transition-duration", "0s");
  await expect(dialog.getByRole("img", { name: /生徒2/u })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(link).toBeFocused();
  await expect(search).toHaveValue("生徒2");
  await page.getByRole("button", { name: "絞り込みを解除" }).click();
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(/\/gallery\?sort=newest&view=list$/u);
  await expect(firstSlot).toHaveAttribute("aria-setsize", "8");
  const wearer = page.getByRole("combobox", { name: "着用者" });
  await wearer.press("Enter");
  await expect(page.getByRole("option", { name: "プラナ" })).toBeVisible();
  await expect(popup).toHaveCSS("opacity", "1");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(wearer).toBeFocused();
  await page.getByRole("button", { name: "カード表示" }).click();
  await expect(page).toHaveURL(/\/gallery\?sort=newest$/u);
  expect(blocked).toEqual([]);
});

async function expectGalleryToFit(page: Page, width: number) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.documentElement;
        // A reserved gutter can reduce the layout width even when scrollbars are hidden.
        const available = Math.min(root.offsetWidth, root.clientWidth);
        return { viewport: window.innerWidth, overflow: root.scrollWidth - available };
      }),
    )
    .toEqual({ viewport: width, overflow: 0 });
}

test("refreshes only the filtered thumbnail batch after an image expires @desktop", async ({
  page,
}) => {
  const { cards } = await mockGallery(page, 3);
  const card = cards[0]!;
  const image = page.locator(`img[src="${media}/thumbnails/${card.cardId}.webp"]`);
  await page.goto("/gallery");
  await expect(image).toBeVisible();

  const expired = `${media}/thumbnails/expired.webp`;
  const batches: string[] = [];
  await page.route(
    (url) => url.pathname === `${endpoint}/thumbnails`,
    (route) => {
      batches.push(new URL(route.request().url()).searchParams.get("ids") ?? "");
      if (batches.length > 1) return route.fallback();
      return route.fulfill({
        headers: privateCache,
        json: {
          schemaVersion: 1,
          items: [
            {
              cardId: card.cardId,
              url: expired,
              expiresAt: new Date(Date.now() + 300_000).toISOString(),
            },
          ],
        },
      });
    },
  );
  await page.route(expired, (route) => route.fulfill({ status: 403, headers: privateCache }));
  const failure = page.waitForResponse(expired);
  await page.getByRole("searchbox", { name: "生徒名" }).fill(card.studentName);
  await failure;
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
  expect(batches).toEqual([card.cardId, card.cardId]);
});

test("keeps the gallery in place when opening a filter with a visible scrollbar @desktop", async ({
  playwright,
  baseURL,
}) => {
  const browser = await playwright.chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    const page = await browser.newPage({ baseURL, viewport: { width: 1920, height: 1080 } });
    await mockGallery(page, 48);
    await page.goto("/gallery");
    const firstCard = page.locator("[data-gallery-card]").first();
    await expect(firstCard).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const before = await firstCard.boundingBox();

    await page.getByRole("combobox", { name: "学校", exact: true }).click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await expect(page.locator("body")).toHaveCSS("overflow-y", "hidden");
    expect(await firstCard.boundingBox()).toEqual(before);

    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toBeHidden();
    expect(await firstCard.boundingBox()).toEqual(before);

    await page.setViewportSize({ width: 320, height: 1080 });
    await expectGalleryToFit(page, 320);
  } finally {
    await browser.close();
  }
});

test("reflows the virtual collection across wide and narrow layouts @desktop", async ({ page }) => {
  await mockGallery(page, 18);
  await page.goto("/gallery?sort=unknown&view=unknown");
  const list = page.getByRole("list", { name: "生徒図鑑" });
  await expect(page.getByRole("combobox", { name: "並べ替え" })).toContainText("レア度が低い順");
  await expect(page.getByRole("button", { name: "カード表示" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(list.getByRole("listitem").first()).toBeVisible();
  const firstRow = () =>
    list
      .getByRole("listitem")
      .evaluateAll(
        (items) =>
          items.filter(
            (item) => item.getBoundingClientRect().top === items[0]?.getBoundingClientRect().top,
          ).length,
      );
  for (const [width, columns] of [
    [1920, 4],
    [2560, 5],
    [320, 1],
  ] as const) {
    await page.setViewportSize({ width, height: 1080 });
    await expect.poll(firstRow).toBe(columns);
    await expectGalleryToFit(page, width);
  }
  await page.getByRole("button", { name: "リスト表示" }).click();
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await expect.poll(firstRow).toBe(1);
  await expectGalleryToFit(page, 320);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect.poll(firstRow).toBe(2);
  await page.getByRole("button", { name: "カード表示" }).click();
  await expect.poll(firstRow).toBe(2);
  await expectGalleryToFit(page, 1920);
});

test("opens a student at the top and wraps long names with 200% text", async ({ page }) => {
  const studentName = "西園寺 アレクサンドリーナ（美術展覧会実行委員・冬季特別衣装）";
  const displayName = "青葉台の放課後放送委員会からのお知らせ担当";
  const cards = [0, 1, 2].map((index) => ({
    ...cardFixture(index, 4),
    studentId: studentId(0),
    studentName,
    rarity: 1 as const,
    collector: { ...collectors.first, displayName },
  }));
  await mockGallery(page, 0, { cards: () => cards, roster: [rosterEntry(cards[0]!)] });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/gallery?view=list");
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await page.getByRole("combobox", { name: "着用者" }).press("Enter");
  await expect(page.getByRole("option", { name: "プラナ" })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "依頼者" })).toBeFocused();
  const cover = page.getByRole("link", { name: /3枚のカードを見る/u });
  await cover.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await cover.click();
  const group = page.getByRole("list", { name: /の獲得カード/u });
  await expect(group.getByRole("link")).toHaveCount(3);
  await expect(page.getByRole("heading", { name: studentName })).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await group.getByRole("link").first().press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(displayName, { exact: true })).toBeVisible();
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(dialog.getByRole("button", { name: "拡大表示を閉じる" })).toBeInViewport();
});

test("starts the list and roster after authentication while the gallery is still loading", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 568, height: 320 });
  const session = Promise.withResolvers<void>();
  const screen = Promise.withResolvers<void>();
  const roster = Promise.withResolvers<void>();
  const { requests } = await mockGallery(page, 1);
  const calls: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith(endpoint)) calls.push(path);
  });
  await page.route("**/api/v1/session?*", async (route) => {
    await session.promise;
    await route.fallback();
  });
  await page.route("**/assets/GalleryPage-*.js", async (route) => {
    await screen.promise;
    await route.fallback();
  });
  await page.route("**/api/v1/gallery/roster", async (route) => {
    await roster.promise;
    await route.fallback();
  });
  try {
    const authenticating = page.waitForRequest("**/api/v1/session?*");
    await page.goto("/gallery", { waitUntil: "domcontentloaded" });
    await authenticating;
    expect(calls).toEqual([]);
    session.resolve();
    await expect.poll(() => calls.toSorted()).toEqual([endpoint, `${endpoint}/roster`]);
    await expect(page.getByRole("searchbox")).toHaveCount(0);
    const pending = page.getByRole("main").getByRole("status");
    await expect(pending).toHaveText("図鑑を読み込み中…");
    await expect(pending).toHaveCSS("opacity", "1");
    await expect(pending.locator("svg")).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("main")).not.toContainText("画面を読み込んでいます");
    if (isMobile) {
      const bar = page.locator("nav[data-mobile-bar]");
      expect(await pending.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
        await bar.evaluate((el) => el.getBoundingClientRect().top),
      );
      await page.setViewportSize({ width: 390, height: 844 });
    }
    const tabStarts = () =>
      page
        .locator("main output svg, [data-gallery-loading] svg")
        .evaluate((svg) =>
          svg.getAnimations({ subtree: true }).map((animation) => animation.startTime),
        );
    const starts = await tabStarts();
    expect(starts).toHaveLength(3);
    screen.resolve();
    await expect(page.getByText("生徒の名簿を確認中")).toBeVisible();
    expect(await tabStarts()).toEqual(starts);
  } finally {
    session.resolve();
    screen.resolve();
    roster.resolve();
  }
  await expect(page.getByRole("status")).toHaveText("獲得済み 1 / 1体");
  expect(requests.pages).toEqual([0]);
  expect(calls.filter((path) => path === `${endpoint}/roster`)).toHaveLength(1);
});

test("loads every card page before displaying a virtualized collection @desktop", async ({
  page,
}) => {
  const remainingPages = Promise.withResolvers<void>();
  const { cards, requests } = await mockGallery(page, 1_000, {
    waitForSecondPage: remainingPages.promise,
  });
  const loading = page.locator("[data-gallery-loading]");
  const indexBox = loading.locator("svg");
  try {
    await page.goto("/gallery");
    await expect(indexBox).toHaveAttribute("aria-hidden", "true");
    const starts = await indexBox.evaluate((svg) =>
      svg
        .getAnimations({ subtree: true })
        .map(({ effect }) => Math.round(effect?.getTiming().delay ?? 0)),
    );
    expect(starts).toEqual([180, 930, 1680]);
    await expect(page.getByRole("status")).toHaveText("図鑑を読み込み中…");
    const progress = page.getByText("100枚を読み込みました");
    await expect(progress).toBeVisible();
    await expect(page.getByRole("combobox", { name: "依頼者" })).toBeDisabled();
    await expect(page.getByRole("searchbox")).toBeEditable();
    await expect(page.getByRole("list", { name: "生徒図鑑" })).toHaveCount(0);
    const motion = () =>
      page
        .locator("main")
        .evaluate((main) =>
          main
            .getAnimations({ subtree: true })
            .map((animation) => Number(animation.effect?.getComputedTiming().endTime)),
        );
    await expect.poll(async () => (await motion()).length).toBeGreaterThan(0);
    expect((await motion()).every((end) => end <= 5000)).toBe(true);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(motion).toEqual([]);
    await expect(indexBox).toBeInViewport({ ratio: 1 });
    await expect(progress).toBeVisible();
    await page.emulateMedia({ forcedColors: "active" });
    await expect(indexBox).toBeHidden();
    await expect(progress).toBeInViewport({ ratio: 1 });
    await page.emulateMedia({ forcedColors: "none", reducedMotion: "reduce" });
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(page.getByText("100枚取得")).toBeInViewport({ ratio: 1 });
      await expect(loading).toBeHidden();
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(indexBox).toBeInViewport({ ratio: 1 });
    await expect(progress).toBeInViewport();
    expect(requests.thumbnails).toEqual([]);
    expect(requests.originals).toEqual([]);
    expect(requests.png).toEqual([]);
  } finally {
    remainingPages.resolve();
  }

  await expect(page.getByRole("status")).toHaveText("獲得済み 1,000 / 1,000体");
  await expect(loading).toHaveCount(0);
  await expect(page.getByText("100枚を読み込みました")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "依頼者" })).toBeEnabled();
  expect(requests.pages).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
  const gallery = page.getByRole("list", { name: "生徒図鑑" });
  await expect(gallery.getByRole("listitem").first()).toHaveAttribute("aria-setsize", "1000");
  expect(await gallery.getByRole("listitem").count()).toBeLessThan(50);
  await expect.poll(() => requests.thumbnails.length).toBeGreaterThan(0);
  expect(requests.thumbnails.length).toBeLessThan(50);
  const positions = await gallery
    .getByRole("listitem")
    .evaluateAll((items) => items.map((item) => Number(item.getAttribute("aria-posinset"))));
  const position = positions.find((current, index) => positions[index + 1] !== current + 1)!;
  const boundary = gallery.locator(`[aria-posinset="${position}"]`);
  await boundary.getByRole("link").focus();
  await expect(gallery.locator(`[aria-posinset="${position}"]`).getByRole("link")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    gallery.locator(`[aria-posinset="${position + 1}"]`).getByRole("link"),
  ).toBeFocused();
  await page.evaluate(() => window.scrollTo(0, 0));

  await page.getByRole("combobox", { name: "並べ替え" }).press("Enter");
  await page.getByRole("option", { name: "レア度が高い順" }).press("Enter");
  const lastPageCard = gallery.getByRole("link", { name: /生徒1000、星4つ/u });
  await expect(lastPageCard).toBeVisible();
  await expect(lastPageCard.getByText("★★★★", { exact: true })).toBeVisible();
  await expect(lastPageCard).toHaveAttribute("href", new RegExp(RegExp.escape(cards[999]!.cardId)));

  expect(requests.originals).toEqual([]);
  expect(requests.png).toEqual([]);
});

test("keeps only the latest Tab destination across unacquired rows and cancels on interruption @desktop", async ({
  page,
}) => {
  await page.clock.install();
  const roster = Array.from({ length: 101 }, (_, index) => ({
    ...cardFixture(index, 101),
    rarity: 1 as const,
  }));
  const acquired = roster.filter((_, index) => index % 25 === 0);
  await mockGallery(page, 0, { cards: () => acquired, roster: roster.map(rosterEntry) });
  await page.goto("/gallery");
  const collection = page.getByRole("list", { name: "生徒図鑑" });
  const slot = (position: number) =>
    collection.locator(`[aria-posinset="${position}"]`).getByRole("link");
  await slot(1).focus();
  await expect(slot(26)).toHaveCount(0);
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 200));

  // The row can already be rendered before the virtualizer confirms its final position.
  await page.keyboard.press("Tab");
  await expect(slot(26)).toBeInViewport();
  await expect(slot(1)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(slot(51)).toBeInViewport();
  await page.clock.runFor(200);
  await expect(slot(51)).toBeFocused();

  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await page.clock.runFor(200);
  await expect(slot(51)).toBeFocused();
  await expect(slot(51)).toBeInViewport();

  await page.keyboard.press("Shift+Tab");
  await expect(slot(26)).toBeInViewport();
  await page.evaluate(() => window.scrollBy({ top: -window.innerHeight, behavior: "instant" }));
  await expect(slot(26)).not.toBeInViewport();
  await page.clock.runFor(200);
  await expect(slot(51)).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(slot(76)).toBeInViewport();
  const filter = page.getByRole("combobox", { name: "並べ替え" });
  await filter.focus();
  await page.clock.runFor(200);
  await expect(filter).toBeFocused();

  // The last navigation is uninterrupted. Let native scroll events and the
  // virtualizer's animation frames settle together after refocusing the grid.
  await page.clock.resume();
  await slot(51).focus();
  await expect(slot(51)).toBeFocused();
  await expect(slot(51)).toBeInViewport();
  await expect(slot(26)).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  await expect(slot(26)).toBeInViewport();
  await expect(slot(26)).toBeFocused();
});

test("filters the full roster and sorts by rarity and first acquisition @desktop", async ({
  page,
}) => {
  const first = {
    ...cardFixture(4, 10),
    studentName: "獲得済み二つ星",
    rarity: 2,
  } as const;
  const duplicate = {
    ...cardFixture(0, 10),
    studentId: first.studentId,
    studentName: first.studentName,
    rarity: first.rarity,
  } as const;
  const recent = {
    ...cardFixture(1, 10),
    studentName: "獲得済み三つ星",
    rarity: 3,
  } as const;
  const locked = {
    ...cardFixture(2, 10),
    studentName: "未入手一つ星",
    schoolName: "トリニティ総合学園",
    rarity: 1,
  } as const;
  const secret = {
    ...cardFixture(3, 10),
    studentName: "ひみつ四つ星",
    schoolName: "秘匿学園",
    rarity: 4,
  } as const;
  const starless = { ...cardFixture(5, 10), rarity: 0 } as const;
  await mockGallery(page, 0, {
    cards: () => [duplicate, recent, first],
    roster: [starless, recent, first, secret, locked].map(rosterEntry),
  });
  await page.goto("/gallery");
  await expect(page).toHaveTitle("生徒図鑑 | シッテムの箱 議事録 | SHITTIM CHEST ARCHIVE");

  const progress = page.getByRole("status").filter({ hasText: "獲得済み" });
  await expect(progress).toHaveText("獲得済み 2 / 5体");
  await expect(page.getByRole("link", { name: "獲得カード", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "図鑑を更新" })).toHaveCount(0);
  const list = page.getByRole("list", { name: "生徒図鑑" });
  const slots = list.getByRole("listitem");
  await expect(slots).toHaveCount(5);
  await expect(slots.nth(0)).toContainText(locked.studentName);
  await expect(slots.nth(1)).toContainText(first.studentName);
  await expect(slots.nth(2)).toContainText(recent.studentName);
  await expect(slots.nth(3)).toHaveAccessibleName("？？？？？、星4つ、未入手");
  await expect(slots.nth(4)).toHaveAccessibleName("？？？？？、星0つ、未入手");

  const acquiredOnly = page.getByRole("checkbox", { name: "獲得済みのみ表示", exact: true });
  await expect(acquiredOnly).not.toBeChecked();
  await acquiredOnly.check();
  await expect(page).toHaveURL((url) => url.searchParams.get("acquired") === "1");
  await expect(slots).toHaveCount(2);
  await expect(slots.nth(0)).toContainText(first.studentName);
  await expect(slots.nth(1)).toContainText(recent.studentName);
  await acquiredOnly.uncheck();
  await expect(page).toHaveURL((url) => !url.searchParams.has("acquired"));
  await expect(slots).toHaveCount(5);

  const sort = page.getByRole("combobox", { name: "並べ替え" });
  await sort.click();
  await page.getByRole("option", { name: "初回獲得日が新しい順" }).click();
  await expect(slots.nth(0)).toContainText(recent.studentName);
  await expect(slots.nth(1)).toContainText(first.studentName);
  for (const index of [2, 3, 4]) {
    await expect(slots.nth(index)).toHaveAccessibleName(/未入手$/u);
  }
  await sort.click();
  await page.getByRole("option", { name: "初回獲得日が古い順" }).click();
  await expect(slots.nth(0)).toContainText(first.studentName);
  await expect(slots.nth(1)).toContainText(recent.studentName);
  for (const index of [2, 3, 4]) {
    await expect(slots.nth(index)).toHaveAccessibleName(/未入手$/u);
  }

  const studentSearch = page.getByRole("searchbox", { name: "生徒名" });
  await studentSearch.fill("一つ星");
  await expect(slots).toHaveCount(1);
  await expect(slots.first()).toContainText(locked.studentName);
  await studentSearch.fill(secret.studentName);
  await expect(slots).toHaveCount(0);
  await studentSearch.clear();

  const school = page.getByRole("combobox", { name: "学校" });
  await school.click();
  await expect(page.getByRole("option", { name: secret.schoolName })).toHaveCount(0);
  await page.getByRole("option", { name: locked.schoolName }).click();
  await expect(slots).toHaveCount(1);
  await expect(slots.first()).toContainText(locked.studentName);
  await acquiredOnly.check();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("school") === locked.schoolName &&
      url.searchParams.get("acquired") === "1",
  );
  await expect(slots).toHaveCount(0);
  await page.getByRole("button", { name: "絞り込みを解除" }).click();
  await expect(acquiredOnly).not.toBeChecked();
  await expect(slots).toHaveCount(5);

  await page.getByRole("combobox", { name: "レア度" }).click();
  await page.getByRole("option", { name: "星4つ" }).click();
  await expect(slots).toHaveCount(1);
  await expect(slots.first()).toHaveAccessibleName("？？？？？、星4つ、未入手");
  await expect(progress).toHaveText("獲得済み 2 / 5体");
});

test("lists every duplicate card and counts copies within the chosen requester @desktop", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const secondRequester = {
    ...collectors.first,
    id: collectors.second.id,
    avatar: { ...collectors.first.avatar, url: `${media}/second-avatar.webp` },
  };
  const names = ["ひなた", "しおり", "あおい", "みなと"];
  const card = (
    index: number,
    student: number,
    collector: GalleryCollectionCard["collector"],
    performer: GalleryCollectionCard["performer"] = "participant-a",
  ): GalleryCollectionCard => ({
    ...cardFixture(index, 10),
    studentId: studentId(student),
    studentName: names[student]!,
    rarity: 1,
    collector,
    performer,
  });
  const hinataOther = card(0, 0, secondRequester);
  const hinataNewest = card(1, 0, collectors.first);
  const shioriNewest = card(2, 1, collectors.first);
  const aoiOther = card(3, 2, secondRequester);
  const hinataSecond = card(4, 0, collectors.first, "participant-b");
  const shioriFirst = card(5, 1, collectors.first, "participant-b");
  const aoiFirst = card(6, 2, collectors.first);
  const hinataFirst = card(7, 0, collectors.first);
  const unknownOwner = card(8, 3, null);
  await mockGallery(page, 0, {
    cards: () => [
      hinataOther,
      hinataNewest,
      shioriNewest,
      aoiOther,
      hinataSecond,
      shioriFirst,
      aoiFirst,
      hinataFirst,
      unknownOwner,
    ],
    roster: [hinataFirst, shioriFirst, aoiFirst, unknownOwner].map(rosterEntry),
  });
  await page.route(secondRequester.avatar.url, (route) =>
    route.fulfill({ path: thumbnailPath, contentType: "image/webp" }),
  );
  await page.goto("/gallery");
  await expect(page.getByRole("status")).toHaveText("獲得済み 4 / 4体");

  const duplicates = page.getByRole("checkbox", { name: "2枚以上の生徒のみ表示" });
  await duplicates.click();
  await expect(duplicates).toBeChecked();
  await expect(page.getByRole("status")).toHaveText("該当する生徒 3人・カード 8枚");
  const collection = page.getByRole("list", { name: "生徒図鑑", exact: true });
  await expect(
    collection.getByRole("listitem").getByRole("heading", { name: /ひなた.*4枚/u }),
  ).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  const requester = page.getByRole("combobox", { name: "依頼者" });
  await requester.click();
  const sameName = page.getByRole("option", { name: collectors.first.displayName, exact: true });
  await expect(sameName).toHaveCount(2);
  const option = sameName.filter({
    has: page.locator(`img[src="${collectors.first.avatar.url}"]`),
  });
  await expect(option.locator("img")).toBeVisible();
  await expect
    .poll(() => option.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(sameName.locator(`img[src="${secondRequester.avatar.url}"]`)).toBeVisible();
  await option.click();
  await expect(requester.locator("img")).toHaveAttribute("src", collectors.first.avatar.url);
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("requester") === collectors.first.id &&
      url.searchParams.get("duplicates") === "1",
  );
  await expect(page.getByRole("status")).toHaveText("該当する生徒 2人・カード 5枚");
  await expect(page.getByRole("heading", { name: /ひなた.*3枚/u })).toBeVisible();
  await expect(page.getByRole("heading", { name: /あおい/u })).toHaveCount(0);
  const firstLink = collection.locator(`a[href^="/gallery/${hinataFirst.cardId}?"]`);
  await expect(collection.getByRole("link").first()).toHaveAttribute(
    "href",
    new RegExp(RegExp.escape(hinataFirst.cardId), "u"),
  );
  await firstLink.click();

  const viewer = page.getByRole("dialog");
  await expect(viewer.getByText("1 / 5", { exact: true })).toBeVisible();
  const next = viewer.getByRole("button", { name: "次のカード" });
  for (const [index, match] of [hinataSecond, hinataNewest, shioriFirst, shioriNewest].entries()) {
    await next.press("Enter");
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `/gallery/${match.cardId}` &&
        url.searchParams.get("requester") === collectors.first.id &&
        url.searchParams.get("duplicates") === "1",
    );
    await expect(viewer.getByText(`${index + 2} / 5`, { exact: true })).toBeVisible();
  }
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await viewer.getByRole("button", { name: "拡大表示を閉じる" }).click();
  await expect(firstLink).toBeFocused();
  await expect(duplicates).toBeChecked();
  await expect(requester.locator("img")).toHaveAttribute("src", collectors.first.avatar.url);

  await duplicates.click();
  await expect(duplicates).not.toBeChecked();
  await expect(page.getByRole("status")).toHaveText("該当する生徒 3人・カード 6枚");
  await expect(collection.getByRole("listitem").first()).toHaveAttribute("aria-setsize", "6");
  await expect(collection.getByRole("heading")).toHaveCount(0);
  await firstLink.click();

  await expect(viewer.getByText("1 / 6", { exact: true })).toBeVisible();
  for (const [index, match] of [
    hinataSecond,
    hinataNewest,
    shioriFirst,
    shioriNewest,
    aoiFirst,
  ].entries()) {
    await next.press("Enter");
    await expect(viewer.getByText(`${index + 2} / 6`, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `/gallery/${match.cardId}` &&
        url.searchParams.get("requester") === collectors.first.id &&
        !url.searchParams.has("duplicates") &&
        !url.searchParams.has("performer"),
    );
  }
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await viewer.getByRole("button", { name: "拡大表示を閉じる" }).click();
  await expect(firstLink).toBeFocused();
  await page.getByRole("button", { name: "絞り込みを解除" }).click();
  await expect(page).toHaveURL((url) => url.search === "");
  await expect(requester).toContainText("すべて");
  await expect(page.getByRole("status")).toHaveText("獲得済み 4 / 4体");
});

test("filters grouped cards by the selected performer and requester", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const card = (
    index: number,
    student: number,
    name: string,
    performer: GalleryCollectionCard["performer"],
    collector: GalleryCollectionCard["collector"] = collectors.first,
  ): GalleryCollectionCard => ({
    ...cardFixture(index, 10),
    studentId: studentId(student),
    studentName: name,
    rarity: 1,
    performer,
    collector,
  });
  const planaNewest = card(0, 0, "ひなた", "participant-b");
  const aronaNewest = card(1, 0, "ひなた", "participant-a");
  const planaOther = card(2, 1, "しおり", "participant-b", collectors.second);
  const planaFirst = card(3, 0, "ひなた", "participant-b");
  const aronaFirst = card(4, 0, "ひなた", "participant-a");
  const abe = card(5, 2, "あおい", "participant-c", null);
  await mockGallery(page, 0, {
    cards: () => [planaNewest, aronaNewest, planaOther, planaFirst, aronaFirst, abe],
    roster: [
      ...[aronaFirst, planaOther, abe].map(rosterEntry),
      { studentId: studentId(3), studentName: "みなと", schoolName: abe.schoolName, rarity: 1 },
    ],
  });
  await page.goto("/gallery");
  const status = page.getByRole("status");
  const collection = page.getByRole("list", { name: "生徒図鑑", exact: true });
  const performer = page.getByRole("combobox", { name: "着用者" });
  await expect(status).toHaveText("獲得済み 3 / 4体");
  await performer.click();
  const avatars = new Set<string>();
  for (const name of ["アロナ", "プラナ", "安倍晋三"]) {
    const icon = page.getByRole("option", { name }).locator("img");
    await expect(icon).toBeVisible();
    await expect
      .poll(() => icon.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    avatars.add(await icon.evaluate((image: HTMLImageElement) => image.src));
  }
  expect(avatars.size).toBe(3);
  await page.getByRole("option", { name: "安倍晋三" }).click();
  await expect(performer.locator("img")).toBeVisible();
  await expect(status).toHaveText("該当する生徒 1人・カード 1枚");
  await expect(collection.getByRole("link")).toHaveAttribute("href", new RegExp(abe.cardId, "u"));
  await expect(collection.getByRole("listitem")).toHaveCount(1);

  await performer.click();
  await page.getByRole("option", { name: "アロナ" }).click();
  await expect(status).toHaveText("該当する生徒 1人・カード 2枚");

  await performer.click();
  await page.getByRole("option", { name: "プラナ" }).click();
  await expect(status).toHaveText("該当する生徒 2人・カード 3枚");
  const duplicates = page.getByRole("checkbox", { name: "2枚以上の生徒のみ表示" });
  await expect(duplicates).not.toBeChecked();
  const multiCardLinks = collection.getByRole("link", { name: /プラナ.*ひなた/u });
  const singleCardLink = collection.getByRole("link", { name: /プラナ.*しおり/u });
  await expect(multiCardLinks).toHaveCount(2);
  await expect(singleCardLink).toBeVisible();
  const links = collection.getByRole("link");
  await expect(links).toHaveCount(3);
  for (const [index, match] of [planaFirst, planaNewest, planaOther].entries()) {
    await expect(links.nth(index)).toHaveAttribute(
      "href",
      `/gallery/${match.cardId}?performer=participant-b`,
    );
  }

  const first = links.first();
  await first.click();
  const viewer = page.getByRole("dialog");
  await expect(viewer).toHaveAccessibleName("プラナ（ひなた）");
  const next = viewer.getByRole("button", { name: "次のカード" });
  for (const [index, match] of [planaNewest, planaOther].entries()) {
    await next.press("Enter");
    await expect(viewer.getByText(`${index + 2} / 3`, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `/gallery/${match.cardId}` &&
        url.searchParams.get("performer") === "participant-b" &&
        !url.searchParams.has("duplicates"),
    );
  }
  await expect(viewer).toHaveAccessibleName("プラナ（しおり）");
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await viewer.getByRole("button", { name: "前のカード" }).press("Enter");
  await expect(viewer).toHaveAccessibleName("プラナ（ひなた）");
  await viewer.getByRole("button", { name: "拡大表示を閉じる" }).click();
  await expect(first).toBeFocused();
  await expect(performer).toContainText("プラナ");

  await duplicates.check();
  await expect(status).toHaveText("該当する生徒 1人・カード 2枚");
  await expect(links).toHaveCount(2);
  await expect(collection.getByRole("heading", { name: /ひなた.*2枚/u })).toBeVisible();
  await expect(singleCardLink).toHaveCount(0);
  await duplicates.uncheck();
  await expect(status).toHaveText("該当する生徒 2人・カード 3枚");
  await expect(singleCardLink).toBeVisible();

  const search = page.getByRole("searchbox", { name: "生徒名" });
  await search.fill("しおり");
  await expect(status).toHaveText("該当する生徒 1人・カード 1枚");
  await expect(links).toHaveAttribute("href", new RegExp(planaOther.cardId, "u"));
  const requester = page.getByRole("combobox", { name: "依頼者" });
  await requester.click();
  await page.getByRole("option", { name: collectors.first.displayName }).click();
  await expect(status).toHaveText("該当する生徒 0人・カード 0枚");
  await search.clear();
  await expect(status).toHaveText("該当する生徒 1人・カード 2枚");
  await expect(links).toHaveCount(2);
  await expect(multiCardLinks).toHaveCount(2);

  await page.getByRole("button", { name: "絞り込みを解除" }).click();
  await expect(performer).toContainText("すべて");
  await expect(page).toHaveURL((url) => url.search === "");
  await expect(status).toHaveText("獲得済み 3 / 4体");
});

test("commits a Japanese IME search after composition ends @desktop", async ({ page }) => {
  await mockGallery(page, 0, {
    roster: [
      { studentId: studentId(0), studentName: "プラナ", schoolName: "シッテムの箱", rarity: 1 },
      { studentId: studentId(1), studentName: "アロナ", schoolName: "シッテムの箱", rarity: 1 },
    ],
  });
  await page.goto("/gallery");
  const search = page.getByRole("searchbox", { name: "生徒名" });
  const entries = page.getByRole("list", { name: "生徒図鑑" }).getByRole("listitem");
  await expect(entries).toHaveCount(2);
  await search.focus();

  const cdp = await page.context().newCDPSession(page);
  for (const text of ["ら", "らな", "ラナ"]) {
    await cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
    await expect(search).toHaveValue(text);
    await expect(page).toHaveURL(/\/gallery$/u);
    await expect(entries).toHaveCount(2);
  }

  await cdp.send("Input.insertText", { text: "ラナ" });
  await expect(search).toHaveValue("ラナ");
  await expect(search).toBeFocused();
  await expect(page).toHaveURL((url) => url.searchParams.get("q") === "ラナ");
  await expect(entries).toHaveCount(1);
  await expect(entries.first()).toContainText("プラナ");
});

test("leaves PNG media unloaded on hover and restores focus and scroll after viewing @desktop", async ({
  page,
}) => {
  const { cards, requests } = await mockGallery(page, 48);
  await page.goto("/gallery?sort=newest");
  await expect(page.getByRole("status")).toHaveText("獲得済み 48 / 48体");
  const gallery = page.getByRole("list", { name: "生徒図鑑" });
  await gallery.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 1100));
  const card = cards[12]!;
  const path = `/gallery/${card.cardId}?sort=newest`;
  const trigger = gallery.locator(`a[href="${path}"]`);
  await trigger.hover();
  const selected = card.cardId;
  await expect.poll(() => requests.details).toContain(selected);
  await expect.poll(() => requests.originals).toEqual([selected]);
  expect(requests.png).toEqual([]);
  await trigger.focus();
  const beforeScroll = await page.evaluate(() => window.scrollY);
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() => requests.png).toEqual([`/originals/${selected}.png?ticket=1`]);
  expect(requests.originals).toEqual([selected]);
  await expect.poll(() => requests.details).toContain(cards[11]!.cardId);
  await expect.poll(() => requests.details).toContain(cards[13]!.cardId);
  await expect(dialog.getByRole("button", { name: "拡大表示を閉じる" })).toBeFocused();
  const next = dialog.getByRole("button", { name: "次のカード" });
  await next.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveAccessibleName("アロナ（生徒14）");
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveAccessibleName("アロナ（生徒15）");
  await expect(next).toBeFocused();
  await expect
    .poll(() => requests.originals)
    .toEqual([selected, cards[13]!.cardId, cards[14]!.cardId]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/gallery\?sort=newest$/u);
  await expect(gallery.locator(`a[href="${path}"]`)).toBeFocused();
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - beforeScroll))
    .toBeLessThan(3);
});

for (const animationFormat of ["gif", "apng"] as const) {
  test(`previews only the hovered ${animationFormat} and keeps its thumbnail until the animation loads @desktop`, async ({
    page,
  }) => {
    const first = cardFixture(0, 3);
    const waitingAnimation = Promise.withResolvers<void>();
    const { requests } = await mockGallery(page, 3, {
      animatedCards: [first.cardId, cardFixture(1, 3).cardId],
      animationFormat,
      waitForAnimation: waitingAnimation.promise,
    });
    await page.goto("/gallery");
    const card = page.getByRole("link", { name: "生徒1、星1つを拡大" });
    const thumbnail = card.locator('img[src*="/thumbnails/"]');
    const animation = card.locator(`img[src*=".${animationFormat}?"]`);
    const animationRequest = `/originals/${first.cardId}.${animationFormat}?ticket=1`;
    try {
      await card.focus();
      await expect.poll(() => requests.details).toContain(first.cardId);
      expect(requests.originals).toEqual([]);
      await card.hover();
      await expect.poll(() => requests.animations).toEqual([animationRequest]);
      await expect(thumbnail).toBeVisible();
      await expect(animation).toHaveCSS("opacity", "0");
    } finally {
      waitingAnimation.resolve();
    }
    await expect(animation).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await expect(animation).toHaveCount(0);
    await expect(thumbnail).toBeVisible();
    await card.hover();
    await expect(animation).toHaveCSS("opacity", "1");
    await card.click();
    const dialog = page.getByRole("dialog", { name: "アロナ（生徒1）" });
    await expect(dialog.getByRole("img", { name: "アロナ（生徒1）" })).toHaveAttribute(
      "src",
      `${media}${animationRequest}`,
    );
    await expect(animation).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "アニメーションを一時停止" })).toBeVisible();
    expect(requests.originals).toEqual([first.cardId]);
  });
}

test("drops a late GIF ticket when the pointer leaves its collection cover @desktop", async ({
  page,
}) => {
  const newer = cardFixture(0, 2);
  const cover = { ...newer, cardId: cardFixture(1, 2).cardId, postedAt: "2026-11-13T00:00:00Z" };
  const waitingTicket = Promise.withResolvers<void>();
  const { requests } = await mockGallery(page, 2, {
    cards: () => [newer, cover],
    roster: [rosterEntry(cover)],
    animatedCards: [cover.cardId],
    waitForAnimationTicket: waitingTicket.promise,
  });
  await page.goto("/gallery");
  const group = page.getByRole("link", { name: "生徒1、星1つ、2枚のカードを見る" });
  try {
    await group.hover();
    await expect.poll(() => requests.originals).toEqual([cover.cardId]);
    await page.mouse.move(0, 0);
  } finally {
    waitingTicket.resolve();
  }
  await expect(group.locator('img[src*="/thumbnails/"]')).toBeVisible();
  await expect(group.locator('img[src*=".gif?"]')).toHaveCount(0);
  expect(requests.animations).toEqual([]);
});

test("keeps the thumbnail after GIF failure and skips previews with Save Data @desktop", async ({
  page,
}) => {
  const first = cardFixture(0, 3);
  const second = cardFixture(1, 3);
  const { requests } = await mockGallery(page, 3, { animatedCards: [first.cardId, second.cardId] });
  const failedImage = page.route(`${media}/originals/${first.cardId}.gif?*`, (route) =>
    route.fulfill({ status: 403, headers: privateCache }),
  );
  await failedImage;
  await page.goto("/gallery");
  const firstLink = page.getByRole("link", { name: "生徒1、星1つを拡大" });
  const failedResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === `/originals/${first.cardId}.gif`,
  );
  await firstLink.hover();
  expect((await failedResponse).status()).toBe(403);
  await expect(firstLink.locator('img[src*=".gif?"]')).toHaveCount(0);
  await expect(firstLink.locator('img[src*="/thumbnails/"]')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "connection", { value: { saveData: true } });
  });
  await page.getByRole("link", { name: "生徒2、星1つを拡大" }).hover();
  // Let the hover debounce elapse before asserting the absence of a second request.
  await page.waitForTimeout(170);
  expect(requests.originals).toEqual([first.cardId]);
});

for (const animationFormat of ["gif", "apng"] as const) {
  test(`starts a ${animationFormat} paused with reduced motion and plays only on request @desktop`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const selected = cardFixture(0, 2);
    const { requests } = await mockGallery(page, 2, {
      animatedCards: [selected.cardId],
      animationFormat,
    });
    await page.goto("/gallery");
    const card = page.getByRole("link", { name: "生徒1、星1つを拡大" });
    await card.hover();
    await card.focus();
    await expect.poll(() => requests.details).toContain(selected.cardId);
    expect(requests.originals).toEqual([]);
    await card.click();
    const dialog = page.getByRole("dialog", { name: "アロナ（生徒1）" });
    const image = dialog.getByRole("img", { name: "アロナ（生徒1）" });
    const thumbnailUrl = `${media}/thumbnails/${selected.cardId}.webp`;
    await expect(image).toHaveAttribute("src", thumbnailUrl);
    expect(requests.animations).toEqual([]);
    await dialog.getByRole("button", { name: "アニメーションを再生" }).click();
    const animationRequest = `/originals/${selected.cardId}.${animationFormat}?ticket=1`;
    await expect(image).toHaveAttribute("src", `${media}${animationRequest}`);
    await expect.poll(() => requests.animations).toEqual([animationRequest]);
    await dialog.getByRole("button", { name: "アニメーションを一時停止" }).click();
    await expect(image).toHaveAttribute("src", thumbnailUrl);
    await expect(dialog.getByRole("button", { name: "アニメーションを再生" })).toBeVisible();
    expect(requests.originals).toEqual([selected.cardId]);
  });
}

test("supports dark reduced-motion mobile viewing and refreshes an expired PNG URL @mobile", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const { cards, requests } = await mockGallery(page, 3, { expireFirstOriginal: true });
  await page.goto("/gallery?sort=newest");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const schoolFilter = page.getByRole("combobox", { name: "学校", exact: true });
  await schoolFilter.tap();
  const schoolLogoChip = page
    .getByRole("option", { name: "ゲヘナ学園" })
    .locator("span:has(> img)");
  await expect(schoolLogoChip).toHaveCSS("background-color", "rgb(253, 251, 246)");
  await page.keyboard.press("Escape");
  const firstCard = page.getByRole("link", { name: "生徒1、星1つを拡大" });
  await firstCard.tap();
  const dialog = page.getByRole("dialog", { name: "アロナ（生徒1）" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("transition-duration", "0s");
  const card = cards[0]!;
  await expect
    .poll(() => requests.png)
    .toEqual([`/originals/${card.cardId}.png?ticket=1`, `/originals/${card.cardId}.png?ticket=2`]);
  const image = dialog.getByRole("img", { name: "アロナ（生徒1）" });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
  const zoom = dialog.getByRole("button", { name: "拡大", exact: true });
  await expect(zoom).toBeEnabled();
  const next = dialog.getByRole("button", { name: "次のカード" });
  await expect(next).toHaveCSS("opacity", "1");
  await zoom.tap();
  await expect(dialog.getByRole("button", { name: "縮小", exact: true })).toBeEnabled();
  await next.tap();
  await expect(page.getByRole("dialog")).toHaveAccessibleName("アロナ（生徒2）");
  await expect(page.getByRole("dialog").getByRole("button", { name: "前のカード" })).toBeVisible();
  await page.getByRole("button", { name: "拡大表示を閉じる" }).tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(firstCard).toBeFocused();
});

test("reveals each viewer arrow only at its image edge on a desktop pointer @desktop", async ({
  page,
}) => {
  await mockGallery(page, 3);
  await page.goto("/gallery?sort=newest");
  await page.getByRole("link", { name: "生徒2、星1つを拡大" }).click();

  const dialog = page.getByRole("dialog");
  const image = dialog.getByRole("img", { name: "アロナ（生徒2）" });
  await expect(image).toBeVisible();
  await image.evaluate((element: HTMLImageElement) => element.decode());
  expect(
    await image.evaluate((element: HTMLImageElement) => ({
      width: element.naturalWidth,
      height: element.naturalHeight,
    })),
  ).toEqual(originalSize);
  const previous = dialog.getByRole("button", { name: "前のカード" });
  const next = dialog.getByRole("button", { name: "次のカード" });

  await image.hover();
  await expect(previous).toHaveCSS("opacity", "0");
  await expect(next).toHaveCSS("opacity", "0");

  const { width, height } = await image.evaluate((element) => ({
    width: element.clientWidth,
    height: element.clientHeight,
  }));
  await image.hover({ position: { x: width * 0.12, y: height / 2 } });
  await expect(previous).toHaveCSS("opacity", "1");
  await expect(next).toHaveCSS("opacity", "0");

  await image.hover({ position: { x: width * 0.88, y: height / 2 } });
  await expect(previous).toHaveCSS("opacity", "0");
  await expect(next).toHaveCSS("opacity", "1");
  await next.click();
  await expect(dialog).toHaveAccessibleName("アロナ（生徒3）");
  await expect(next).toBeDisabled();
});

test("reveals regular and secret roster slots after acquisition @desktop", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const regular = {
    ...cardFixture(1, 42),
    studentName: "通常生徒",
    rarity: 3,
  } as const;
  const starless = {
    ...cardFixture(2, 42),
    studentName: "星なしの生徒",
    rarity: 0,
  } as const;
  const fourStar = {
    ...cardFixture(3, 42),
    studentName: "星4の生徒",
    rarity: 4,
  } as const;
  let acquired: readonly GalleryCollectionCard[] = [];
  const roster = [regular, starless, fourStar].map(rosterEntry);
  const { requests } = await mockGallery(page, 0, { cards: () => acquired, roster });

  await page.goto("/gallery");
  await expect(page).toHaveTitle(/生徒図鑑/u);
  await expect(page.getByRole("heading", { name: "生徒図鑑" })).toBeVisible();
  await expect(page.getByRole("link", { name: "生徒図鑑", exact: true })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("獲得済み 0 / 3体");
  const collection = page.getByRole("list", { name: "生徒図鑑" });
  const regularSlot = collection.getByRole("listitem", { name: "通常生徒、星3つ、未入手" });
  await expect(regularSlot.getByText("？", { exact: true })).toBeVisible();
  await expect(collection.getByText("？？？？？", { exact: true })).toHaveCount(2);
  await expect(collection.getByText(starless.studentName)).toHaveCount(0);
  await expect(collection.getByText(fourStar.studentName)).toHaveCount(0);
  expect(requests.thumbnails).toEqual([]);

  acquired = [regular, starless, fourStar];
  await page.reload();
  await expect(page.getByRole("status")).toHaveText("獲得済み 3 / 3体");
  await expect(collection.getByText("？", { exact: true })).toHaveCount(0);
  await expect(collection.getByText("？？？？？", { exact: true })).toHaveCount(0);
  const revealed = collection.getByRole("link", { name: "星なしの生徒、星0つを拡大" });
  await expect(revealed).toBeVisible();
  await expect(collection.getByRole("link", { name: "星4の生徒、星4つを拡大" })).toBeVisible();
  await revealed.click();
  await expect(page.getByRole("dialog", { name: "アロナ（星なしの生徒）" })).toBeVisible();
  await page.getByRole("button", { name: "拡大表示を閉じる" }).click();
  await expect(revealed).toBeFocused();
});

test("uses the first acquisition across pages and restores position after browsing duplicates @desktop", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const totalCards = 102;
  const cards = Array.from({ length: totalCards }, (_, index) => cardFixture(index, totalCards));
  const named = (index: number, performer: GalleryCollectionCard["performer"]) =>
    ({
      ...cardFixture(index, totalCards),
      studentId: studentId(500),
      studentName: "同じ生徒（衣装）",
      schoolName: "アビドス高等学校",
      rarity: 1,
      performer,
    }) as const;
  cards[0] = named(0, "participant-a");
  cards[100] = named(100, "participant-b");
  const first = named(101, "participant-c");
  cards[101] = first;
  const ordinary = cards[1]!;
  const locked: GalleryRosterEntry[] = Array.from({ length: 60 }, (_, index) => ({
    studentId: studentId(index + 200),
    studentName: `未入手の生徒${index + 1}`,
    schoolName: "アビドス高等学校",
    rarity: 1,
  }));
  const roster: GalleryRosterEntry[] = [
    ...locked.slice(0, 20),
    rosterEntry(ordinary),
    ...locked.slice(20),
    rosterEntry(first),
  ];
  const catalogParams = new URLSearchParams({ school: first.schoolName });
  const laterPage = Promise.withResolvers<void>();
  const { requests } = await mockGallery(page, 0, {
    cards: () => cards,
    roster,
    waitForSecondPage: laterPage.promise,
  });
  try {
    await page.goto(`/gallery?${catalogParams}`);
    await expect(page.getByRole("status")).toHaveText("図鑑を読み込み中…");
    await expect(page.getByRole("list", { name: "生徒図鑑" })).toHaveCount(0);
  } finally {
    laterPage.resolve();
  }
  await expect(page.getByRole("status")).toHaveText("獲得済み 2 / 62体");
  const collection = page.getByRole("list", { name: "生徒図鑑" });
  const slot = collection.getByRole("link", { name: "同じ生徒（衣装）、星1つ、3枚のカードを見る" });
  await page.getByRole("button", { name: "絞り込みを解除" }).focus();
  await page.keyboard.press("Tab");
  await expect(collection.getByRole("link", { name: "生徒2、星1つを拡大" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(slot).toBeFocused();
  await expect(slot.getByText("3枚", { exact: true })).toBeVisible();
  await expect(slot.locator("img").first()).toHaveAttribute(
    "src",
    `${media}/thumbnails/${first.cardId}.webp`,
  );
  await expect.poll(() => requests.pages).toEqual([0, 100]);
  expect(requests.originals).toEqual([]);
  const beforeScroll = await page.evaluate(() => window.scrollY);
  expect(beforeScroll).toBeGreaterThan(0);
  await page.keyboard.press("Enter");

  const group = page.getByRole("list", { name: "同じ生徒（衣装）の獲得カード" });
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("student") === first.studentId &&
      url.searchParams.get("school") === first.schoolName,
  );
  await expect(page.getByRole("heading", { name: first.studentName })).toBeFocused();
  const groupLinks = group.getByRole("link");
  await expect(groupLinks).toHaveCount(3);
  await expect(groupLinks.first().getByText("初回獲得", { exact: true })).toBeVisible();
  await expect(groupLinks.first()).toHaveAccessibleName(/安倍晋三/u);
  await expect(groupLinks.last()).toHaveAccessibleName(/アロナ/u);
  await groupLinks.first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("安倍晋三（同じ生徒）（衣装）");
  await dialog.getByRole("button", { name: "次のカード" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveAccessibleName("プラナ（同じ生徒）（衣装）");
  await page.keyboard.press("Escape");
  await expect(groupLinks.first()).toBeFocused();
  await page.getByRole("button", { name: "図鑑に戻る" }).click();
  await expect(page).toHaveURL((url) => url.search === `?${catalogParams}`);
  await expect(slot).toBeFocused();
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - beforeScroll))
    .toBeLessThan(3);

  const acquiredOnly = page.getByRole("checkbox", { name: "獲得済みのみ表示" });
  await acquiredOnly.check();
  await slot.click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("student") === first.studentId &&
      url.searchParams.get("acquired") === "1",
  );
  await page.getByRole("button", { name: "図鑑に戻る" }).click();
  await expect(acquiredOnly).toBeChecked();
});

test("restores the deep collection scroll and focus after reflow and browser Back @desktop", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 800 });
  const studentCount = 360;
  const cards = Array.from({ length: studentCount }, (_, index) =>
    cardFixture(index, studentCount),
  );
  const student = cards.at(-2)!;
  const finalDraw = cardFixture(studentCount, studentCount + 1);
  const duplicate = { ...student, cardId: finalDraw.cardId, postedAt: finalDraw.postedAt };
  await mockGallery(page, 0, {
    cards: () => [...cards, duplicate],
    roster: cards.map(rosterEntry),
  });
  await page.goto("/gallery?sort=newest");
  await expect(page.getByRole("status")).toHaveText("獲得済み 360 / 360体");
  const collection = page.getByRole("list", { name: "生徒図鑑" });
  const slot = collection.getByRole("link", {
    name: `${student.studentName}、星2つ、2枚のカードを見る`,
  });
  const wideHeight = await collection.evaluate((list) => list.getBoundingClientRect().height);

  await page.setViewportSize({ width: 520, height: 800 });
  await expect
    .poll(() => collection.evaluate((list) => list.getBoundingClientRect().height))
    .toBeGreaterThan(wideHeight * 2);
  // The last acquired row stays mounted while the virtual grid remeasures its total height.
  await slot.scrollIntoViewIfNeeded();
  await expect(slot).toBeInViewport();
  await slot.focus();
  const beforeScroll = await page.evaluate(() => window.scrollY);
  expect(beforeScroll).toBeGreaterThan(15_000);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL((url) => url.searchParams.get("student") === student.studentId);
  await expect(page.getByRole("heading", { name: student.studentName })).toBeFocused();
  await expect(collection).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(/\/gallery\?sort=newest$/u);
  await expect(slot).toBeFocused();
  await expect(slot).toBeInViewport();
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - beforeScroll))
    .toBeLessThan(3);
  await page.keyboard.press("Shift+Tab");
  await expect(collection.getByRole("link", { name: "生徒360、星4つを拡大" })).toBeFocused();
});

test("opens a legacy card deep link and returns to the filtered collection @desktop", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { cards } = await mockGallery(page, 3);
  await page.goto(`/gallery/${cards[2]!.cardId}?rarity=4`);
  const dialog = page.getByRole("dialog", { name: "アロナ（生徒3）" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/gallery\?rarity=4$/u);
  await expect(page.getByRole("status")).toHaveText("獲得済み 3 / 3体");
  const cardsInCollection = page.getByRole("list", { name: "生徒図鑑" }).getByRole("link");
  await expect(cardsInCollection).toHaveCount(1);
  await expect(cardsInCollection.first()).toHaveAccessibleName("生徒3、星4つを拡大");
});

test("uses the shared paper and ink in the gallery, menus and viewer @desktop", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await mockGallery(page, 5);
  await page.goto("/gallery");
  const gallery = page.locator("[data-gallery]");
  const trigger = page.getByRole("combobox", { name: "依頼者" });
  const first = page.getByRole("list", { name: "生徒図鑑" }).getByRole("link").first();
  await expect(first).toBeVisible();
  for (const [paper, ink, muted, link] of [
    ["rgb(253, 251, 246)", "rgb(23, 50, 77)", "rgb(80, 107, 129)", "rgb(33, 110, 135)"],
    ["rgb(30, 34, 40)", "rgb(243, 239, 231)", "rgb(191, 188, 179)", "rgb(169, 203, 229)"],
  ] as const) {
    await expect(gallery).toHaveCSS("background-color", paper);
    await expect(first).toHaveCSS("color", ink);
    await expect(first.locator("time")).toHaveCSS("color", muted);
    await trigger.press("Enter");
    await expect(page.locator("[data-select-popup]:visible")).toHaveCSS("background-color", paper);
    await expect(page.getByRole("option").first()).toHaveCSS("color", ink);
    await expect(page.getByRole("option").first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("checkbox", { name: "獲得済みのみ表示" })).toBeFocused();
    await expect(page.getByRole("listbox")).toBeHidden();
    await page.keyboard.press("Shift+Tab");
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveCSS("outline-color", link);
    await first.press("Enter");
    const viewer = page.getByRole("dialog");
    await expect(viewer).toHaveCSS("background-color", paper);
    await expect(viewer).toHaveCSS("color", ink);
    await page.keyboard.press("Escape");
    await expect(first).toBeFocused();
    await page.getByRole("switch", { name: "ダークモード" }).click();
  }
});

test("keeps search input while waiting for the roster and never shows false empty slots", async ({
  page,
}) => {
  const roster = Promise.withResolvers<void>();
  const { requests } = await mockGallery(page, 2);
  await page.route(`**${endpoint}/roster`, async (route) => {
    await roster.promise;
    await route.fallback();
  });
  const search = page.getByRole("searchbox");
  const requester = page.getByRole("combobox", { name: "依頼者" });
  try {
    await page.goto(`/gallery?requester=${collectors.second.id}`);
    await expect(page.getByText("生徒の名簿を確認中")).toBeInViewport();
    await expect(requester).toBeDisabled();
    await expect(requester.locator("[data-select-value]")).toHaveText("—");
    await expect(page.getByText(/枚を読み込みました/u)).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "学校" })).toBeDisabled();
    await search.fill("生徒2");
    await expect(page.getByText("未入手")).toHaveCount(0);
    await expect(page.getByRole("list", { name: "生徒図鑑" })).toHaveCount(0);
  } finally {
    roster.resolve();
  }
  const results = page.getByRole("list", { name: "生徒図鑑" });
  await expect(results.getByRole("link")).toHaveCount(1);
  await expect(results.getByRole("link")).toHaveAccessibleName(/生徒2/u);
  await expect(requester).toBeEnabled();
  await expect(requester.locator("[data-select-value]")).toHaveText(collectors.second.displayName);
  await expect(search).toBeFocused();
  expect(requests.pages).toEqual([0]);
});

test("offers a fresh retry instead of waiting forever on a repeated cursor @desktop", async ({
  page,
}) => {
  const { requests } = await mockGallery(page, 101);
  await page.route(
    (url) => url.pathname === endpoint && url.searchParams.get("cursor") === "100",
    (route) =>
      route.fulfill({
        headers: privateCache,
        json: { schemaVersion: 1, contract: "gallery-collection-v1", items: [], nextCursor: "100" },
      }),
    { times: 1 },
  );
  await page.goto("/gallery");
  await expect(page.getByRole("alert")).toHaveText(/カードの一覧を読み込めませんでした/u);
  await expect(page.getByRole("list", { name: "生徒図鑑" })).toHaveCount(0);
  await page.getByRole("button", { name: "もう一度試す" }).click();
  await expect(page.getByRole("status")).toHaveText("獲得済み 101 / 101体");
  expect(requests.pages).toEqual([0, 0, 100]);
});

test("retries the roster after a temporary error @desktop", async ({ page }) => {
  await mockGallery(page, 1);
  await page.route(
    `**${endpoint}/roster`,
    (route) =>
      route.fulfill({
        status: 503,
        json: {
          error: {
            code: "GALLERY_UNAVAILABLE",
            message: "Unavailable",
            requestId: "roster-fixture",
          },
        },
      }),
    { times: 1 },
  );
  await page.goto("/gallery");
  await expect(page.getByRole("alert")).toContainText("生徒の名簿を読み込めませんでした。");
  await expect(page.getByRole("list", { name: "生徒図鑑" })).toHaveCount(0);
  await page.getByRole("button", { name: "もう一度試す" }).click();
  await expect(page.getByRole("status")).toHaveText("獲得済み 1 / 1体");
});
