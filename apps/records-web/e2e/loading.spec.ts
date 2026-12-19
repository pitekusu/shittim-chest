import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("session loading animates until ready and respects reduced motion", async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  const { promise: sessionReady, resolve: releaseSession } = Promise.withResolvers<void>();
  await page.route("**/api/v1/session?*", async (route) => {
    await sessionReady;
    await route.fulfill({
      json: {
        schemaVersion: 1,
        authenticated: false,
        isAdmin: false,
        user: null,
        csrfToken: null,
      },
    });
  });

  try {
    await page.goto("/");
    const loading = page.getByRole("main");
    const status = page.getByRole("status");
    await expect(loading).toHaveAttribute("aria-busy", "true");
    await expect(loading.getByRole("heading", { name: "シッテムの箱 議事録" })).toBeVisible();
    await expect(loading.getByRole("link")).toHaveCount(0);
    await expect(status).toContainText("記録庫を開いています");
    const animationTime = () =>
      loading.evaluate((element) =>
        Math.max(
          0,
          ...element
            .getAnimations({ subtree: true })
            .filter((animation) => animation.playState === "running")
            .map((animation) => Number(animation.currentTime)),
        ),
      );
    const initialTime = await animationTime();
    await expect.poll(animationTime).toBeGreaterThan(initialTime);

    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      await expect(status).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    }

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(() => loading.evaluate((element) => element.getAnimations({ subtree: true }).length))
      .toBe(0);
    await expect(status).toBeVisible();
  } finally {
    releaseSession();
  }

  await expect(page.getByRole("heading", { name: "シッテムの箱 議事録" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Discordでログイン" })).toBeVisible();
});
