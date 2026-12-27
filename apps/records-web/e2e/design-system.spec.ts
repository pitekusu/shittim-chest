import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { chapters } from "../src/design/chapters";

const path = "/design-system";
const canonical = "https://shittim.pitekusu.dev/design-system";
const heading = (page: Page, id: string) => page.locator("h2#" + id);

async function book(page: Page, url = path) {
  const unexpected: string[] = [];
  page.on("request", (r) => {
    const request = new URL(r.url());
    if (request.pathname.startsWith("/api/") || request.hostname !== "127.0.0.1")
      unexpected.push(request.pathname);
  });
  page.on("pageerror", (error) => unexpected.push(error.name));
  page.on("console", (message) => {
    if (/content security policy/iu.test(message.text())) unexpected.push("CSP");
  });
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/design-system{,/index.html,/}", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        "content-security-policy":
          "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'",
      },
    });
  });
  await page.goto(url);
  await expect(page.getByRole("heading", { level: 1, name: "シッテムの箱の装丁" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return unexpected;
}

async function go(page: Page, id: string) {
  const open = page.getByRole("button", { name: "目次", exact: true });
  if (await open.isVisible()) await open.click();
  const active = page.getByRole("navigation", { name: "章の目次" });
  await expect(active.getByRole("link")).toHaveCount(chapters.length);
  await active.locator('a[href$="#' + id + '"]').press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(heading(page, id)).toBeFocused();
  await expect(heading(page, id)).toBeInViewport({ ratio: 1 });
}

test("public chapters open directly with metadata and browser history", async ({ page }) => {
  const network = await book(page, path + "/index.html#brand");
  await expect(page).toHaveURL(/\/design-system#brand$/u);
  await expect(page).toHaveTitle("デザインシステム | シッテムの箱");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", canonical);
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute("content", canonical);
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute(
    "content",
    /アカシア/u,
  );
  await expect(page.getByRole("heading", { level: 2 })).toHaveCount(chapters.length);
  await expect(heading(page, "brand")).toBeInViewport({ ratio: 1 });
  await page.reload();
  await expect(heading(page, "brand")).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByRole("button", { name: "余白と比率" }).click();
  const diagram = page.locator('[data-guides="true"]');
  const bounds = await diagram.getByText("66", { exact: true }).evaluate((label) => {
    const print = label.parentElement!;
    const { width, top, bottom } = print.getBoundingClientRect();
    const gap = -Number.parseFloat(getComputedStyle(print, "::before").top);
    return { width, top: top - gap, bottom: bottom + gap, gap };
  });
  expect(bounds.gap).toBeCloseTo(bounds.width / 6, 1);
  expect(bounds.top).toBeGreaterThan((await diagram.boundingBox())!.y);
  expect(bounds.bottom).toBeLessThan((await diagram.getByText("アロナ").boundingBox())!.y);
  await go(page, "colors");
  await go(page, "motion");
  await page.goBack();
  await expect(heading(page, "colors")).toBeFocused();
  await page.goForward();
  await expect(heading(page, "motion")).toBeFocused();
  await heading(page, "typography").evaluate((node) => node.scrollIntoView());
  await expect(page.locator('aside a[aria-current="location"]')).toHaveAttribute(
    "href",
    /#typography$/u,
  );
  await go(page, "colophon");
  expect(network).toEqual([]);
});

test("the bookplate and Archive line use the ink for each surface in both themes", async ({
  page,
}) => {
  const network = await book(page, path + "#brand");
  const chapter = page.locator('section[aria-labelledby="brand"]');
  const pale = "rgb(200, 229, 239)";
  const navy = "rgb(18, 61, 104)";
  for (const ink of [navy, pale]) {
    if (ink === pale) await page.getByRole("switch").click();
    const drawing = chapter.locator("[data-guides] span[aria-hidden]").first();
    await expect(drawing).toHaveCSS("color", ink);
    for (const [caption, color] of [
      ["紺の布に白藍", pale],
      ["生成りの紙に濃紺", navy],
    ]) {
      const signature = chapter
        .locator("figure")
        .filter({ hasText: caption })
        .locator('p[lang="en"]');
      await expect(signature.locator("[aria-hidden]")).toHaveCSS("color", color);
      await expect(signature.getByText("Archive", { exact: true })).toHaveCSS("color", color);
    }
  }
  expect(network).toEqual([]);
});

test("the brand chapter offers both S marks at original and small sizes", async ({ page }) => {
  const network = await book(page, path + "#brand");
  for (const [id, name] of [
    ["navy", "紺地に水色の箔"],
    ["ivory", "生成りに濃紺"],
  ] as const) {
    const image = page.getByRole("img", { name: name + "の円形ロゴ" });
    await expect(image).toHaveJSProperty("naturalWidth", 1024);
    for (const [label, prefix] of [
      ["原図", "shittim-s-"],
      ["小型版", "seal-"],
    ]) {
      const link = page.getByRole("link", { name: name + "の" + label + "を保存（SVG）" });
      const download = page.waitForEvent("download");
      await link.click();
      expect((await download).suggestedFilename()).toBe(prefix + id + ".svg");
    }
  }
  expect(network).toEqual([]);
});

test("cover and current chapter survive history and a short viewport", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: isMobile ? "dark" : "light" });
  const network = await book(page);
  await expect(page).toHaveScreenshot("design-system-cover.png", {
    animations: "disabled",
    scale: "css",
    maxDiffPixels: 20,
  });
  await go(page, "motion");
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await page.goForward();
  await expect(heading(page, "motion")).toBeFocused();

  await page.setViewportSize({ width: 768, height: 470 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await go(page, "colophon");
  await expect(page.locator("aside a[aria-current]")).toHaveAttribute("href", /#colophon$/u);
  await page.getByRole("button", { name: "目次", exact: true }).click();
  const current = page.getByRole("dialog").locator("a[aria-current]");
  await expect(current).toBeFocused();
  await expect(current).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "目次", exact: true })).toBeFocused();
  expect(network).toEqual([]);
});

test("readable cover, theme switch and keyboard at ordinary and enlarged sizes", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const network = await book(page);
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "本文へ移動" });
  await expect(skip).toBeFocused();
  await skip.press("Enter");
  await expect(heading(page, "philosophy")).toBeFocused();
  await expect(page.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole("switch").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.setViewportSize({ width: 320, height: 760 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
    document.querySelectorAll("details").forEach((d) => (d.open = true));
  });
  await page.getByLabel("見本にする言葉").fill("1234567890日本語とLatinの組み合わせ".repeat(2));
  await page.getByRole("button", { name: "200％", exact: true }).click();
  const marker = page.getByRole("button", { name: "しおりを挟む", exact: true });
  await page.keyboard.press("Tab");
  await expect(marker).toBeFocused();
  await expect(marker).toHaveCSS("outline-style", "solid");
  await marker.press("Space");
  await expect(marker).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("しおりがあります", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(network).toEqual([]);
});

test("compare snapshots by key, view full-size and return focus", async ({ page }) => {
  const network = await book(page, path + "#evolution");
  const section = page.locator('section[aria-labelledby="evolution"]');
  await section.getByRole("tab", { name: "ログイン" }).press("ArrowRight");
  const selected = section.getByRole("tab", { name: "一覧", exact: true });
  await expect(selected).toHaveAttribute("aria-selected", "true");
  await expect(section.getByRole("cell", { name: "6件" })).toBeVisible();
  await section
    .getByRole("tabpanel", { name: "一覧", exact: true })
    .getByRole("button", { name: "重ねる" })
    .click();
  const slider = section.getByRole("slider");
  await slider.press("End");
  await expect(slider).toHaveValue("100");
  await slider.press("Home");
  await expect(slider).toHaveValue("0");
  await section.getByRole("button", { name: "旧版", exact: true }).click();
  const before = section.getByRole("button", { name: /一覧.*10月7日.*拡大/u });
  await before.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "原寸で見る" }).click();
  await expect(dialog.getByRole("img")).toHaveJSProperty("naturalWidth", 1440);
  await page.keyboard.press("Escape");
  await expect(before).toBeFocused();
  await section.getByRole("tab", { name: "スマホの一覧" }).click();
  await expect(section.getByRole("cell", { name: "624px" })).toBeVisible();
  await section.getByRole("tab", { name: "議論の中身" }).click();
  await expect(section.getByRole("cell", { name: "27.2px" })).toBeVisible();
  expect(network).toEqual([]);
});

test("swatches read real light and dark tokens and local examples keep their inputs", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (v: string) => {
          document.documentElement.dataset.copied = v;
        },
      },
    });
  });
  const network = await book(page, path + "#colors");
  for (const label of ["記録を読む紙", "集計の紙", "この本の紙"]) {
    await expect(
      page.getByRole("button", { name: `ダークの${label} #1E2228をコピー` }),
    ).toBeVisible();
  }
  const values = await page.locator("figure [data-records-palette]").evaluateAll((samples) =>
    samples.slice(0, 2).map((sample) => {
      const css = getComputedStyle(sample);
      return [
        css.getPropertyValue("--records-reading-surface").trim().toUpperCase(),
        css.getPropertyValue("--records-ink-900").trim().toUpperCase(),
      ];
    }),
  );
  expect(values).toEqual([
    ["#FDFBF6", "#17324D"],
    ["#1E2228", "#F3EFE7"],
  ]);
  for (const [i, name] of ["ライト", "ダーク"].entries()) {
    const [surface, ink] = values[i];
    await expect(
      page.getByRole("button", { name: name + "の紺布と暗い紙の蔵書印（白藍） #C8E5EFをコピー" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: name + "の生成りの紙の蔵書印（濃紺） #123D68をコピー" }),
    ).toBeVisible();
    await page.getByRole("button", { name: new RegExp("^" + name + "の記録を読む紙") }).click();
    await expect(page.locator("html")).toHaveAttribute("data-copied", surface);
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5]
        .map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return r * 0.2126 + g * 0.7152 + b * 0.0722;
    };
    const [dark, light] = [luminance(surface), luminance(ink)].sort((a, b) => a - b);
    const ratio = (light + 0.05) / (dark + 0.05);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    await expect(
      page.locator('figure [data-records-palette="' + (i ? "dark" : "light") + '"] dd').first(),
    ).toHaveText(ratio.toFixed(2) + "対1");
  }
  await page.getByRole("button", { name: "RGB", exact: true }).click();
  await expect(page.getByRole("button", { name: /ライトの本文 rgb/u })).toBeVisible();
  await page.getByRole("button", { name: "12倍", exact: true }).click();
  await expect(page.getByRole("button", { name: "12倍", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const text = page.getByLabel("見本にする言葉");
  await text.fill("書体の見本123");
  const preview = page.getByText("書体の見本123", { exact: true });
  await expect(preview).toHaveCSS("writing-mode", "vertical-rl");
  await page.getByRole("button", { name: "横書き", exact: true }).click();
  await page.getByRole("button", { name: "800", exact: true }).click();
  await expect(preview).toHaveCSS("writing-mode", "horizontal-tb");
  await expect(preview).toHaveCSS("font-weight", "800");
  const voters = page.getByRole("group", { name: "投票した人" });
  await voters.getByRole("button", { name: "アロナ", exact: true }).click();
  await expect(page.locator('section[aria-labelledby="platforms"] output')).toContainText(
    "アロナ → プラナ",
  );
  const android = page.getByRole("group", { name: "Androidの投票者" });
  await expect(android.getByRole("button", { name: "アロナ" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await android.getByRole("button", { name: "プラナ" }).click();
  await expect(voters.getByRole("button", { name: "プラナ" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator('section[aria-labelledby="platforms"] output')).toContainText(
    "校庭で使えるから。",
  );
  const webVote = page.getByRole("button", { name: /投票結果.*Web版.*拡大/u });
  await webVote.click();
  const plate = page.getByRole("dialog").getByRole("img");
  await expect(plate).toHaveJSProperty("naturalWidth", 1120);
  await expect(plate).toHaveJSProperty("naturalHeight", 746);
  const light = await plate.getAttribute("src");
  await page.keyboard.press("Escape");
  await page.getByRole("switch").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await webVote.click();
  await expect(plate).not.toHaveAttribute("src", light!);
  await expect(plate).toHaveJSProperty("naturalWidth", 1120);
  await expect(plate).toHaveJSProperty("naturalHeight", 746);
  await page.keyboard.press("Escape");
  await voters.getByRole("button", { name: "安倍晋三", exact: true }).click();
  await expect(page.locator('section[aria-labelledby="platforms"] output')).toContainText(
    "安倍晋三 → アロナ",
  );
  expect(network).toEqual([]);
});

test("letter examples load each writer's body and signature fonts on demand", async ({ page }) => {
  const network = await book(page, path + "#typography");
  const hands = page.locator('section[aria-labelledby="typography"] details');
  const fonts = () =>
    page.evaluate(() =>
      Array.from(document.fonts)
        .filter((font) => font.status === "loaded")
        .map((font) => font.family.replaceAll('"', "")),
    );
  for (const [writer, body, closing, signature] of [
    ["アロナ", "Hachi Maru Pop", "アロナより", "Hachi Maru Pop"],
    ["プラナ", "New Tegomin", "プラナ", "New Tegomin"],
    ["安倍晋三", "Yuji Syuku", "安倍晋三", "Zhi Mang Xing"],
  ]) {
    const row = hands.filter({ has: page.locator("summary").filter({ hasText: writer }) });
    const summary = row.locator("summary");
    await expect(summary).toContainText(body);
    await expect(summary).toContainText(signature);
    const sample = row.getByText("窓辺の席で");
    await expect(sample).toBeHidden();
    expect(await fonts()).not.toContain(body);
    await summary.press("Enter");
    await expect(sample).toBeVisible();
    await expect(sample).toHaveCSS("font-family", new RegExp(body, "u"));
    await expect(sample.getByText(closing, { exact: true })).toHaveCSS(
      "font-family",
      new RegExp(signature, "u"),
    );
    await expect.poll(fonts).toEqual(expect.arrayContaining([body, signature]));
  }
  expect(network).toEqual([]);
});

test("the example measures the actual opinion grid and spacing tokens @desktop", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const network = await book(page, path + "#layout");
  const example = page.locator('section[aria-labelledby="layout"]');
  const speeches = example.getByRole("article");
  await expect(speeches).toHaveCount(6);
  const index = example.getByRole("navigation", { name: "発言を選ぶ" });
  const grid = index.locator("..");
  const profile = example.getByRole("region", { name: "読んでいる発言" });
  const width = (await grid.boundingBox())!.width;
  const columns = width >= 64 * 16 ? 3 : 2;
  const expectedGap = Math.round(width * 0.04);
  await expect(
    example.getByText(`${Math.round(width)}px ${columns}列 間隔${expectedGap}px`),
  ).toBeVisible();
  expect(await grid.evaluate((el) => parseFloat(getComputedStyle(el).columnGap))).toBeCloseTo(
    width * 0.04,
    1,
  );
  expect((await profile.boundingBox())!.x).toBeLessThan((await speeches.first().boundingBox())!.x);
  await example.getByRole("button", { name: "スマホ幅" }).click();
  await expect(example.getByText(/390px\s+1列/u)).toBeVisible();
  expect((await profile.boundingBox())!.x).toBeCloseTo((await speeches.first().boundingBox())!.x);
  await index.getByRole("button", { name: "4 最終案、プラナ" }).click();
  await expect(profile).toContainText("プラナ");
  await expect(profile).toContainText("最終案");
  await expect(speeches.nth(3).getByRole("heading")).toBeFocused();
  const ruler = example.getByLabel("余白の寸法").locator("i");
  await expect(ruler).toHaveCount(6);
  expect(
    await ruler.evaluateAll((steps) =>
      steps.every((n) => getComputedStyle(n).width === n.previousElementSibling?.textContent),
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(example.getByRole("button", { name: "スマホ幅" })).toBeHidden();
  expect(network).toEqual([]);
});

test("high contrast swatches and example links follow the displayed paper", async ({ page }) => {
  await page.emulateMedia({ contrast: "more", colorScheme: "dark" });
  const network = await book(page, path + "#colors");
  const sample = page.locator('figure [data-records-palette="light"]').first();
  await expect(sample).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.getByRole("button", { name: /ライトの記録を読む紙 #FFFFFF/u })).toBeEnabled();
  await expect(sample.locator("dd").first()).toHaveText(/^[\d.]+対1$/u);
  await sample.getByRole("link").click();
  await expect(heading(page, "components")).toBeFocused();
  expect(network).toEqual([]);
});

test("search, selection, status, retry and dialog are local examples", async ({ page }) => {
  const network = await book(page, path + "#components");
  const section = page.locator('section[aria-labelledby="components"]');
  const search = section.getByRole("searchbox");
  await search.fill("図書室");
  const open = section.getByRole("button", { name: /の記録を開く/u });
  await expect(open).toHaveCount(1);
  await section.getByRole("combobox").click();
  await page.getByRole("option", { name: "プラナ" }).click();
  await expect(section.getByText("該当する記録はありません")).toBeVisible();
  await section.getByRole("combobox").click();
  await page.getByRole("option", { name: "すべて" }).click();
  await expect(search).toHaveValue("図書室");
  await section.getByRole("button", { name: "読み込み中", exact: true }).click();
  await expect(section.getByRole("status")).toHaveText("記録を読み込んでいます。");
  await expect(section.locator('[aria-busy="true"] svg')).toBeVisible();
  await expect(open).toHaveCount(0);
  await section.getByRole("button", { name: "エラー", exact: true }).click();
  await section.getByRole("button", { name: "もう一度試す" }).click();
  await expect(search).toHaveValue("図書室");
  await open.click();
  await expect(page.getByRole("dialog")).toContainText("アロナ");
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await section.getByRole("button", { name: "絞り込みを解除" }).click();
  await expect(open).toHaveCount(3);
  expect(network).toEqual([]);
});

test("replay uses the book animation and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const network = await book(page, path + "#motion");
  const section = page.locator('section[aria-labelledby="motion"]');
  const paper = section.locator("[data-session]");
  await section.getByRole("button", { name: "0.25倍速", exact: true }).click();
  await expect
    .poll(() =>
      paper.evaluate((n) =>
        n
          .getAnimations({ subtree: true })
          .some((a) => a.playbackRate === 0.25 && a.effect?.getTiming().duration === 760),
      ),
    )
    .toBe(true);
  await section.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(paper).toHaveAttribute("data-session", "logout");
  await section.getByRole("button", { name: "開く", exact: true }).click();
  await expect(paper).toHaveAttribute("data-session", "login");
  const speed = section.getByRole("group", { name: "ページを繰る速さ" });
  const slow = speed.getByRole("button", { name: "ゆっくり再生" });
  const playback = () =>
    speed.evaluate((controls) =>
      controls
        .parentElement!.getAnimations({ subtree: true })
        .map((a) => [a.playState, a.playbackRate]),
    );
  await slow.click();
  await expect.poll(playback).toContainEqual(["running", 0.25]);
  await speed.getByRole("button", { name: "再生", exact: true }).click();
  await expect.poll(playback).toContainEqual(["running", 1]);
  await speed.getByRole("button", { name: "停止" }).click();
  await expect.poll(playback).toContainEqual(["paused", 1]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(slow).toBeDisabled();
  await expect.poll(playback).toEqual([]);
  await expect(section.getByRole("button", { name: "動きを減らす" })).toBeDisabled();
  await section.getByRole("button", { name: "開く", exact: true }).click();
  expect(await paper.evaluate((n) => n.getAnimations({ subtree: true }).length)).toBe(0);
  expect(network).toEqual([]);
});
