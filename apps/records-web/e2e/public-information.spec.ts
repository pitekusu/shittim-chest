import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import {
  DATA_DELETION_MAILTO,
  DATA_DELETION_SUBJECT,
  LEGAL_CONTACT_EMAIL,
} from "../src/legalContact";

for (const [alias, path, title] of [
  ["/terms/index.html", "/terms", "利用規約"],
  ["/privacy-policy/index.html", "/privacy-policy", "プライバシーポリシー"],
  ["/data-deletion/index.html", "/data-deletion", "データ削除の申請"],
] as const) {
  test(`public HTML alias ${alias} stays anonymous and canonical after reload @desktop`, async ({
    page,
  }) => {
    const apiRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url());
    });
    await page.route("**/api/**", (route) => route.abort());

    await page.goto(alias);
    await expect(page).toHaveURL(new URL(path, page.url()).toString());
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(page).toHaveTitle(`${title} | シッテムの箱`);
    expect(apiRequests).toEqual([]);

    await page.reload();
    await expect(page).toHaveURL(new URL(path, page.url()).toString());
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    expect(apiRequests).toEqual([]);
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`public information works without authentication in ${colorScheme}`, async ({
    page,
    isMobile,
  }) => {
    const width = isMobile ? 320 : 960;
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme });
    const apiRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url());
    });
    await page.route("**/api/**", (route) => route.abort());

    await page.goto("/terms");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("利用規約");
    await page.locator("summary").click();
    await expect(page.getByRole("navigation", { name: "目次" })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.goto("/privacy-policy");
    await expect(
      page.getByRole("heading", { name: "プライバシーポリシー", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "送信先と閲覧範囲" })).toBeVisible();
    await expect(page.getByRole("link", { name: LEGAL_CONTACT_EMAIL })).toHaveAttribute(
      "href",
      `mailto:${LEGAL_CONTACT_EMAIL}`,
    );
    await expect(page).toHaveTitle("プライバシーポリシー | シッテムの箱");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    expect(await new AxeBuilder({ page }).analyze()).toMatchObject({ violations: [] });

    await page
      .getByRole("navigation", { name: "利用者向けの案内" })
      .getByRole("link", { name: "データ削除の申請" })
      .click();
    await expect(
      page.getByRole("heading", { name: "データ削除の申請", exact: true }),
    ).toBeFocused();
    const request = page.getByRole("region", { name: "メールでの申請" });
    const compose = request.getByRole("link", { name: "データ削除をメールで申請" });
    await expect(compose).toHaveAttribute("href", DATA_DELETION_MAILTO);
    await expect(compose).toHaveAccessibleDescription(/開くだけでは申請されません。.*パスワード/u);
    // A user without a mail handler must be able to select the address and subject as plain text.
    await expect(request.getByRole("link")).toHaveCount(1);
    await expect(request.getByText(LEGAL_CONTACT_EMAIL, { exact: true })).toBeVisible();
    await expect(request.getByText(DATA_DELETION_SUBJECT, { exact: true })).toBeVisible();
    await expect(
      page.getByText("パスワード、認証コード、アクセストークンを送る必要はありません。", {
        exact: false,
      }),
    ).toBeVisible();
    expect(await new AxeBuilder({ page }).analyze()).toMatchObject({ violations: [] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "データ削除の申請", exact: true }),
    ).toBeVisible();
    expect(apiRequests).toEqual([]);
  });
}

test("keyboard navigation reaches the retention terms and preserves the section URL", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize(
    isMobile ? { width: 320, height: 740 } : { width: 1920, height: 1080 },
  );
  await page.goto("/privacy-policy");
  const navigation = page.getByRole("navigation", { name: "利用者向けの案内" });
  await expect(navigation.getByRole("link", { name: "プライバシーポリシー" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // A tap can miss in WebKit if blurring the skip link moves the switch before touchend.
  const themeSwitch = page.getByRole("switch", { name: "ダークモード" });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const switchPosition = await themeSwitch.boundingBox();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "本文へ移動" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport({ ratio: 1 });
  expect(await themeSwitch.boundingBox()).toEqual(switchPosition);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();

  const summary = page.getByRole("region", { name: "データの保存期間" });
  if (isMobile) {
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "保存期間の早見表" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(summary.getByRole("heading")).toBeFocused();
  }
  await expect(summary.getByRole("heading")).toBeInViewport();
  const terms = page.getByRole("region", { name: "保存期間と削除" });
  for (const duration of ["最長90日", "原則1日", "最長35日分"]) {
    await expect(summary).toContainText(duration);
    await expect(terms).toContainText(duration);
  }
  await summary.getByRole("link", { name: "保存期間と削除の詳細" }).press("Enter");
  await expect(page).toHaveURL(/\/privacy-policy#privacy-retention$/u);
  await expect(terms.getByRole("heading")).toBeFocused();
  await page.reload();
  await expect(terms.getByRole("heading")).toBeFocused();
  await expect(terms.getByRole("heading")).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(terms.getByRole("link", { name: "データ削除の申請" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: "データ削除をメールで申請" })).toBeInViewport();
});

test("the contact section stays reachable after increasing text size @desktop", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2250, height: 1060 });
  await page.goto("/privacy-policy");
  const contact = page.getByRole("region", { name: "問い合わせ窓口" });
  const address = contact.getByRole("link", { name: LEGAL_CONTACT_EMAIL });
  const deletion = contact.getByRole("link", { name: "データ削除の申請へ" });
  await expect(deletion).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollBy(0, window.innerHeight);
  });
  await expect(contact).toBeInViewport({ ratio: 1 });
  const reference = contact.locator("..");
  await expect(reference).toHaveCSS("position", "sticky");
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  // ResizeObserverが拡大後の高さを測り終える前にフォーカスを移さない。
  await expect(reference).toHaveCSS("position", "static");
  await address.focus();
  await page.keyboard.press("Tab");
  await expect(deletion).toBeFocused();
  await expect(deletion).toBeInViewport({ ratio: 1 });
});

test("the login screen offers the public pages without changing protected routes", async ({
  page,
}) => {
  await page.route("**/api/v1/session*", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        schemaVersion: 1,
        authenticated: false,
        isAdmin: false,
        user: null,
        csrfToken: null,
      }),
    }),
  );
  await page.goto("/records/" + "r".repeat(43));
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("link", { name: "デザインシステム" }).click();
  await expect(page).toHaveURL(/\/design-system$/u);
  await expect(page.getByRole("heading", { name: "シッテムの箱の装丁" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/login$/u);
  await page.getByRole("link", { name: "プライバシーポリシー" }).click();
  await expect(
    page.getByRole("heading", { name: "プライバシーポリシー", exact: true }),
  ).toBeVisible();
});

test("terms, privacy and deletion share navigation, headings and keyboard anchors", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: 880 });
  const apiRequests: string[] = [];
  await page.route("**/api/**", (route) => {
    apiRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto("/terms");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("利用規約");
  await expect(page.getByRole("main")).toContainText("娯楽");
  await expect(page.getByRole("link", { name: LEGAL_CONTACT_EMAIL })).toHaveAttribute(
    "href",
    `mailto:${LEGAL_CONTACT_EMAIL}`,
  );
  await page.locator("summary").press("Enter");
  const toc = page.getByRole("navigation", { name: "目次" });
  await toc.getByRole("link", { name: "投稿と添付画像" }).press("Enter");
  await expect(page.locator("#terms-posts")).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/privacy-policy#privacy-sharing$/u);
  await expect(page.locator("#privacy-sharing")).toBeFocused();
  await expect(page.locator("#privacy-ai ~ p")).toContainText(["Discord"]);
  await expect(page.getByRole("main")).toContainText("学習・追加学習用に使いません");
  const navigation = page.getByRole("navigation", { name: "利用者向けの案内" });
  await navigation.getByRole("link", { name: "データ削除の申請" }).click();
  await expect(page.getByRole("main")).toContainText("利用者情報と関連データすべて");
  await navigation.getByRole("link", { name: "利用規約" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://shittim.pitekusu.dev/terms",
  );
  await expect(navigation.locator('[aria-current="page"]')).toHaveText("利用規約");
  expect(apiRequests).toEqual([]);
});

test.describe("public HTML without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("reviewers can read all documents and follow links @desktop", async ({ page }) => {
    for (const [path, text] of [
      ["/terms", "損害賠償"],
      ["/privacy-policy", "Firebase Installations"],
      ["/data-deletion", "本人確認後に運営が手動で削除"],
    ] as const) {
      // Vite preview does not run CloudFront's extensionless path rewrite.
      expect((await page.goto(`${path}/index.html`))?.status()).toBe(200);
      await expect(page.getByRole("main")).toContainText(text);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "利用者向けの案内" }).getByRole("link"),
      ).toHaveCount(3);
    }
  });
});
