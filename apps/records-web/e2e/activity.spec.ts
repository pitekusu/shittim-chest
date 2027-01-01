import { expect, test } from "@playwright/test";
import { setTimeout as delay } from "node:timers/promises";
import { backend, embed, mediaTime, seek, synchronized, type Viewer } from "./fixtures/activity";

test.describe.configure({ mode: "default" });
test.use({ reducedMotion: "reduce" });

async function capture(viewer: Viewer, name: string) {
  if (process.env.ACTIVITY_RESULTS) {
    await viewer.frame.locator("body").evaluate(() => document.fonts.ready.then(() => true));
    await viewer.page.screenshot({
      scale: "css",
      path: process.env.ACTIVITY_RESULTS + "/" + name + ".png",
    });
  }
}

test("Activity only admits authorized Discord viewers @desktop", async ({ page }) => {
  await page.goto("/activity/");
  await expect(page.getByText("メインチャットで /tv", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "もう一度接続" })).toHaveCount(0);
  const api = await backend();
  try {
    const outside = await embed(page, api, 0, "outside");
    await expect(outside.frame.getByText(/この視聴に参加できません/)).toBeVisible();
    await expect(outside.video).toHaveCount(0);
    expect(outside.errors).toEqual([]);
    await capture(outside, "denied");
  } finally {
    api.close();
  }
});

test("Joining uses a fresh grant after an OAuth failure without changing calls @desktop", async ({
  page,
}) => {
  const api = await backend();
  const calls: string[] = [];
  const verifiers = new Set<string>();
  let rejected = true;
  try {
    const viewer = await embed(
      page,
      {
        ...api,
        async send(path, body) {
          calls.push(path);
          if (path === "join") {
            expect(body).toEqual({
              instanceId: "retry-auth",
              code: "viewer0",
              verifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
            });
            verifiers.add((body as { verifier: string }).verifier);
            if (rejected)
              return { statusCode: 403, headers: {}, body: JSON.stringify({ reason: "auth" }) };
          }
          return api.send(path, body);
        },
      },
      0,
      "retry-auth",
    );
    const alert = viewer.frame.getByRole("alert");
    await expect(alert).toContainText("Discordの認証");
    await expect(alert).not.toContainText("ボイスチャンネル");
    await expect(viewer.video).toHaveCount(0);
    expect(calls).toEqual(["join"]);
    await capture(viewer, "retry-auth");
    rejected = false;
    await viewer.button("もう一度接続").click();
    await expect(viewer.button("みんなで再生")).toBeVisible();
    expect(calls.slice(0, 2)).toEqual(["join", "join"]);
    expect(verifiers.size).toBe(2);
    rejected = true;
    viewer.network.expire = true;
    await expect(alert).toContainText("Discordの認証");
    expect(verifiers.size).toBe(3);
    expect(calls).not.toContain("token");
    await expect(viewer.video).toHaveCount(0);
    expect(viewer.errors).toEqual([]);
  } finally {
    api.close();
  }
});

test("A viewer can join the call after /tv and reconnect from the same screen @desktop", async ({
  page,
}) => {
  const api = await backend();
  let inCall = false;
  const calls: string[] = [];
  const media: string[] = [];
  page.on("request", (request) => {
    if (/christmas-.*\.(mp4|vtt|webp)$/.test(request.url())) media.push(request.resourceType());
  });
  try {
    const viewer = await embed(
      page,
      {
        ...api,
        async send(path, body) {
          calls.push(path);
          if (!inCall && path === "join")
            return { statusCode: 403, headers: {}, body: JSON.stringify({ reason: "voice" }) };
          return api.send(path, body);
        },
      },
      0,
      "waiting-for-voice",
    );
    await expect(viewer.frame.getByRole("alert")).toContainText("ボイスチャンネルに参加");
    await expect(viewer.video).toHaveCount(0);
    expect(calls).toEqual(["join"]);
    expect(media).toEqual([]);
    await capture(viewer, "join-call");
    inCall = true;
    await viewer.button("もう一度接続").click();
    await expect(viewer.button("みんなで再生")).toBeVisible();
    expect(calls.slice(0, 2)).toEqual(["join", "join"]);
    await viewer.leave();
  } finally {
    api.close();
  }
});

test("Main chat keeps viewers from different calls apart @desktop", async ({ browser }) => {
  const api = await backend();
  const pages = await Promise.all([browser.newPage(), browser.newPage(), browser.newPage()]);
  try {
    const host = await embed(pages[0], api, 0, "main-chat");
    await expect(host.button("みんなで再生")).toBeVisible();
    const other = await embed(pages[1], api, 1, "main-chat");
    await expect(other.frame.getByText(/同じボイスチャンネル/)).toBeVisible();
    await expect(other.video).toHaveCount(0);
    const guest = await embed(pages[2], api, 2, "main-chat");
    await expect(guest.status).toHaveText("開始前");
    await expect(host.frame.locator(".count")).toHaveText("2人");
    await host.leave();
    await expect(guest.button("みんなで再生")).toBeVisible();
    await guest.leave();
  } finally {
    await Promise.all(pages.filter((p) => !p.isClosed()).map((p) => p.close()));
    api.close();
  }
});

test("Activity fits small screens and resumes after autoplay denial @mobile", async ({ page }) => {
  const api = await backend();
  const metadata = Promise.withResolvers<void>();
  try {
    await page.route("**/*.mp4", async (route) => {
      await metadata.promise;
      await route.continue();
    });
    await page.addInitScript(() => {
      const play = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "play")!;
      HTMLMediaElement.prototype.play = function () {
        Object.defineProperty(HTMLMediaElement.prototype, "play", play);
        return Promise.reject(new DOMException("Gesture required", "NotAllowedError"));
      };
    });
    const viewer = await embed(page, api, 0, "mobile", true);
    await expect(viewer.status).toHaveText("開始前");
    await expect(viewer.video).toHaveJSProperty("readyState", 0);
    for (const [width, height] of [
      [320, 580],
      [568, 320],
      [390, 780],
    ]) {
      await page.setViewportSize({ width, height });
      const body = viewer.frame.locator("body");
      expect(
        await body.evaluate(
          (body) => body.scrollWidth <= innerWidth && body.scrollHeight <= innerHeight,
        ),
      ).toBe(true);
      await capture(viewer, "waiting-" + width);
    }
    await viewer.button("みんなで再生").tap();
    await expect(viewer.button("視聴を開始")).toBeVisible();
    await capture(viewer, "allow-sound");
    await viewer.button("視聴を開始").tap();
    metadata.resolve();
    await expect(viewer.video).toHaveJSProperty("duration", 246);
    await expect.poll(() => mediaTime(viewer.video)).toBeGreaterThan(0.1);
    await viewer.button("日本語字幕").tap();
    await expect(viewer.frame.locator(".cue")).toBeVisible();
    await capture(viewer, "mobile-play");
    await viewer.click("一時停止");
    await expect(viewer.status).toHaveText("一時停止中");
    await capture(viewer, "mobile-paused");
    await viewer.leave();
  } finally {
    metadata.resolve();
    api.close();
  }
});

test("Watch party syncs six viewers, survives interruptions and transfers control @desktop", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const api = await backend();
  const known: Viewer[] = [];
  async function join(index: number, instance = "party") {
    const page = await browser.newPage({ baseURL, viewport: { width: 960, height: 640 } });
    const viewer = await embed(page, api, index, instance);
    known.push(viewer);
    await expect(viewer.video).toHaveJSProperty("duration", 246, { timeout: 15000 });
    await expect(viewer.video).toHaveJSProperty("videoWidth", 1920);
    return viewer;
  }
  try {
    const host = await join(0);
    const next = await join(1);
    const others = await Promise.all([2, 3, 4].map((i) => join(i)));
    const group = [host, next, ...others];
    await expect(host.frame.locator(".count")).toHaveText("5人");
    await expect(next.frame.locator(".role")).toHaveText(/ホスト 1番/);
    await expect(next.button("みんなで再生")).toHaveCount(0);
    await capture(host, "waiting");
    await capture(next, "guest");
    await Promise.all(group.slice(1).map((viewer) => viewer.click("消音")));
    // Exactly representable with both float and double media-volume implementations.
    await next.frame.getByRole("slider", { name: "音量" }).fill("0.25");
    await next.click("日本語字幕");
    await expect(next.video).toHaveJSProperty("volume", 0.25);
    await expect(host.video).toHaveJSProperty("volume", 1);
    others[0].network.latency = 80;
    await host.click("みんなで再生");
    await synchronized(group);
    await expect(next.frame.locator(".cue")).toBeVisible();
    await expect(host.frame.locator(".cue")).toHaveCount(0);
    await expect(next.button("一時停止")).toHaveCount(0);
    await expect(next.frame.getByRole("progressbar")).toBeVisible();
    await expect.poll(() => mediaTime(host.video)).toBeGreaterThan(1);
    await host.click("一時停止");
    await Promise.all(group.map(({ video }) => expect(video).toHaveJSProperty("paused", true)));
    await seek(host, 88000);
    await expect.poll(() => mediaTime(next.video)).toBeCloseTo(88, 1);
    await expect(host.frame.locator(".time")).toHaveText("1:28 / 4:06");
    await capture(host, "paused");
    await host.click("再開");
    await synchronized(group);

    const late = await join(5);
    group.push(late);
    await expect(late.status).toHaveText(/同期中|読み込み中/);
    await expect
      .poll(async () => {
        if (await late.button("視聴を開始").isVisible()) await late.click("視聴を開始");
        return late.video.evaluate((media: HTMLVideoElement) =>
          media.paused ? 0 : media.currentTime,
        );
      })
      .toBeGreaterThan(87);
    await synchronized(group);
    const separate = await join(6, "different");
    await expect(separate.status).toHaveText("開始前");
    await expect(separate.frame.locator(".count")).toHaveText("1人");
    await separate.leave();
    await expect(host.frame.locator(".bar")).toHaveCSS("opacity", "0", { timeout: 9000 });
    // A decoder resumes after buffering or a corrective seek without user input.
    // Repeated "playing" events must not bring the controls back over the movie.
    const stillHidden = await host.video.evaluate(async (media) => {
      media.dispatchEvent(new Event("playing"));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return media.closest("main")?.dataset.controls;
    });
    expect(stillHidden).toBe("false");
    await capture(host, "movie");
    await host.wake();
    await capture(host, "playing");

    late.network.offline = true;
    await expect(late.status).toHaveText("再接続中");
    await capture(late, "offline");
    await seek(host, 35000);
    await expect.poll(() => mediaTime(next.video)).toBeLessThan(50);
    late.network.offline = false;
    await synchronized(group);
    const renewed = late.page.waitForResponse("**/activity/api/join");
    late.network.expire = true;
    expect((await renewed).status()).toBe(200);
    await synchronized(group);
    // On mobile, sleep can advance wall time while the performance clock stops.
    // A peer may already have evicted this viewer's expired lease.
    const rejoined = late.page.waitForResponse("**/activity/api/join");
    await late.page.route(
      "**/activity/api/state",
      async (route) => {
        await late.video.evaluate(() => {
          const wall = Date.now;
          Date.now = () => wall() + 60_000;
        });
        await route.fulfill({ status: 403, json: {} });
      },
      { times: 1 },
    );
    expect((await rejoined).status()).toBe(200);
    await synchronized(group);
    await late.click("再生位置を同期");
    await expect(late.frame.getByText(/再生位置を同期しています/)).toBeVisible();

    // Delay a real Range fetch while everyone else keeps playing.
    const slow = others[1];
    const gate = Promise.withResolvers<void>();
    await slow.page.route("**/*.mp4", async (route) => {
      await gate.promise;
      await route.continue();
    });
    try {
      await slow.video.evaluate((v: HTMLVideoElement) => {
        v.load();
        void v.play();
      });
      await expect(slow.status).toHaveText("読み込み中");
      await delay(800);
      await capture(slow, "buffering");
    } finally {
      gate.resolve();
    }
    await synchronized(group);
    await slow.video.evaluate((v: HTMLVideoElement) => {
      v.currentTime -= 3;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await synchronized(group);

    await host.leave();
    await expect(next.frame.locator(".role")).toHaveText("あなたがホスト");
    await expect(next.frame.locator(".count")).toHaveText("5人");
    await expect(late.button("一時停止")).toHaveCount(0);
    await next.click("最初から再生");
    await expect.poll(() => mediaTime(late.video)).toBeLessThan(10);
    await seek(next, 244500);
    await expect(late.status).toHaveText("放送終了", { timeout: 9000 });
    await capture(next, "ended");
    await next.click("もう一度みんなで見る");
    await synchronized(group.slice(1));
    await expect.poll(() => mediaTime(late.video)).toBeLessThan(10);
    await Promise.all(group.slice(1).map((v) => v.leave()));
    const fresh = await join(0);
    await expect(fresh.status).toHaveText("開始前");
    await expect(fresh.frame.locator(".count")).toHaveText("1人");
    await fresh.leave();
  } finally {
    await Promise.all(known.filter((v) => !v.page.isClosed()).map((v) => v.page.close()));
    api.close();
  }
});
