import { expect, test } from "@playwright/test";
import { setTimeout as delay } from "node:timers/promises";
import { backend, embed, mediaTime, seek, synchronized, type Viewer } from "./fixtures/activity";

test.describe.configure({ mode: "default" });
test.use({ reducedMotion: "reduce" });

async function capture(viewer: Viewer, name: string) {
  if (process.env.ACTIVITY_RESULTS) {
    const art = viewer.frame.locator(".studio img, .thumb img");
    if (await art.count()) await art.first().evaluate((image: HTMLImageElement) => image.decode());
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
    await expect(viewer.button("アーカイブ")).toBeVisible();
    expect(calls.slice(0, 2)).toEqual(["join", "join"]);
    expect(verifiers.size).toBe(2);
    rejected = true;
    viewer.network.expire = true;
    await viewer.refresh();
    await expect(alert).toContainText("Discordの認証");
    expect(verifiers.size).toBe(3);
    expect(calls).not.toContain("token");
    await expect(viewer.video).toHaveCount(0);
    expect(viewer.errors).toEqual([]);
  } finally {
    api.close();
  }
});

test("The main chat needs no call and downloads no movie until a selection @desktop", async ({
  browser,
}) => {
  const api = await backend();
  const pages = await Promise.all([browser.newPage(), browser.newPage()]);
  const media: string[] = [];
  pages[0].on("request", (request) => {
    if (/\.(mp4|vtt|bin)(?:$|\?)/.test(request.url())) media.push(request.resourceType());
  });
  try {
    const a = await embed(pages[0], api, 0, "main-chat");
    const b = await embed(pages[1], api, 1, "main-chat");
    for (const viewer of [a, b]) {
      await expect(viewer.frame.getByRole("heading", { name: "準備中です" })).toBeVisible();
      await expect(viewer.video).toHaveCount(0);
      await expect(viewer.button("参加")).toHaveCount(0);
    }
    await capture(a, "waiting");
    await a.button("アーカイブ").click();
    await expect(a.frame.getByRole("heading", { name: "放送アーカイブ" })).toBeVisible();
    await capture(a, "archives");
    expect(media).toEqual([]);
    const choice = a.frame.getByRole("button", {
      name: /クリスマス特別編.*枕元に置けないプレゼント/,
    });
    await expect(choice.locator("img")).toHaveAttribute("src", /christmas-.+\.webp$/);
    await choice.click();
    await expect(a.video).toHaveJSProperty("duration", 246);
    await expect.poll(() => mediaTime(a.video)).toBeGreaterThan(0.1);
    await a.click("一時停止");
    await seek(a, 88_000);
    await capture(a, "archive-playback");
    await b.button("アーカイブ").click();
    await b.frame.locator(".thumb").click();
    await expect.poll(() => mediaTime(b.video)).toBeGreaterThan(0);
    await expect.poll(() => mediaTime(b.video)).toBeLessThan(10);
    await expect(a.video).toHaveJSProperty("paused", true);
    await a.click("再生");
    await expect.poll(() => mediaTime(a.video)).toBeGreaterThan(88.2);
    await api.send("fixture", { startsInMs: -30_000 });
    await a.refresh();
    await expect(a.button("放送中の番組へ")).toBeAttached();
    await expect.poll(() => mediaTime(a.video)).toBeGreaterThan(88);
    await a.click("放送中の番組へ");
    await expect(a.status).toHaveText("放送中");
    await expect.poll(() => mediaTime(a.video)).toBeGreaterThanOrEqual(30);
    await expect.poll(() => mediaTime(a.video)).toBeLessThan(55);
    await b.click("アーカイブに戻る");
    await expect(b.video).toHaveCount(0);
    await b.button("放送中の番組へ").click();
    await synchronized([a, b]);
    await a.leave();
    await b.leave();
  } finally {
    await Promise.all(pages.filter((p) => !p.isClosed()).map((p) => p.close()));
    api.close();
  }
});

test("A wrong voice channel suggests the main chat without loading video @desktop", async ({
  page,
}) => {
  const api = await backend();
  try {
    const viewer = await embed(page, api, 1, "wrong-voice");
    await expect(viewer.frame.getByRole("alert")).toContainText(
      "メインチャットの /tv では通話は不要",
    );
    await expect(viewer.video).toHaveCount(0);
  } finally {
    api.close();
  }
});

test("A waiting screen goes on air automatically, thanks viewers and returns to the schedule @desktop", async ({
  page,
}) => {
  test.setTimeout(45_000);
  const api = await backend();
  try {
    await api.send("fixture", { startsInMs: 4_000 });
    const viewer = await embed(page, api, 0);
    await expect(viewer.frame.locator("time")).toHaveText(/月.+日.*\d\d:\d\d/);
    await expect(viewer.video).toHaveCount(0);
    await capture(viewer, "next");
    await expect(viewer.status).toHaveText("放送中", { timeout: 12_000 });
    await expect(viewer.video).toHaveJSProperty("paused", false);
    await capture(viewer, "live");
    await api.send("fixture", { startsInMs: -242_000 });
    await viewer.refresh();
    await expect.poll(() => mediaTime(viewer.video)).toBeGreaterThan(240);
    const thanks = viewer.frame.getByRole("heading", { name: /ご視聴ありがとう/ });
    await expect(thanks).toBeVisible({ timeout: 9_000 });
    await expect(viewer.video).toHaveCount(0);
    await capture(viewer, "thanks");
    await api.send("fixture", { startsInMs: -543_000 });
    await viewer.refresh();
    await expect(viewer.frame.getByRole("heading", { name: "準備中です" })).toBeVisible({
      timeout: 9_000,
    });
    await viewer.leave();
  } finally {
    api.close();
  }
});

test("Mobile autoplay restrictions mute the broadcast without giving a start button @mobile", async ({
  page,
}) => {
  const api = await backend();
  try {
    await page.addInitScript(() => {
      let touched = false;
      document.addEventListener(
        "pointerdown",
        () => {
          touched = true;
        },
        { once: true },
      );
      HTMLVideoElement.prototype.play = function () {
        return this.muted || touched
          ? HTMLMediaElement.prototype.play.call(this)
          : Promise.reject(new DOMException("Muted only", "NotAllowedError"));
      };
    });
    await api.send("fixture", { startsInMs: 60_000 });
    const viewer = await embed(page, api, 0, "main-chat", true);
    await expect(viewer.frame.locator("time")).toBeVisible();
    await capture(viewer, "mobile-next");
    await api.send("fixture", { startsInMs: -62_000 });
    await viewer.refresh();
    await expect(viewer.video).toHaveJSProperty("muted", true);
    await expect(viewer.video).toHaveJSProperty("paused", false);
    await expect.poll(() => mediaTime(viewer.video)).toBeGreaterThan(61);
    await expect(viewer.button("視聴を開始")).toHaveCount(0);
    await capture(viewer, "mobile-live");
    await viewer.click("音を出す");
    await expect(viewer.video).toHaveJSProperty("muted", false);
    await viewer.click("アーカイブ");
    await capture(viewer, "mobile-archives");
    await expect
      .poll(() => viewer.frame.locator("body").evaluate((el) => el.scrollWidth <= innerWidth))
      .toBe(true);
    await viewer.leave();
  } finally {
    api.close();
  }
});

test("Broadcast stays in sync across six screens and independent instances after a late join, reconnect or departure @desktop", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const api = await backend();
  const group: Viewer[] = [];
  try {
    await api.send("fixture", { startsInMs: -67_000 });
    async function join(i: number) {
      const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
      const viewer = await embed(page, api, i, i < 3 ? "main-chat" : "another-instance");
      group.push(viewer);
      await expect(viewer.video).toHaveJSProperty("videoWidth", 1920, { timeout: 15_000 });
      await expect(viewer.button("一時停止")).toHaveCount(0);
      await expect(viewer.button("再生")).toHaveCount(0);
      await expect(viewer.frame.getByRole("slider", { name: "再生位置" })).toHaveCount(0);
      await expect(viewer.frame.getByRole("progressbar")).toHaveCount(1);
      await expect(viewer.video).toHaveJSProperty("controls", false);
      return viewer;
    }
    const first = await join(0);
    const other = await join(1);
    other.network.latency = 80;
    await other.click("日本語字幕");
    const firstVolume = first.frame.getByRole("slider", { name: "音量" });
    const initial = await first.video.evaluate((v: HTMLVideoElement) =>
      v.muted ? 0 : Math.round(v.volume * 100) / 100,
    );
    await expect(firstVolume).toHaveValue(String(initial));
    await firstVolume.fill("0.75");
    const volume = other.frame.getByRole("slider", { name: "音量" });
    await volume.fill("0.25");
    await expect(volume).toHaveValue("0.25");
    // WebKit round-trips the gain through the audio backend with slight rounding.
    await expect
      .poll(() => other.video.evaluate((v: HTMLVideoElement) => v.volume))
      .toBeCloseTo(0.25, 4);
    await expect(firstVolume).toHaveValue("0.75");
    await expect
      .poll(() => first.video.evaluate((v: HTMLVideoElement) => v.volume))
      .toBeCloseTo(0.75, 4);
    await expect(other.frame.locator(".cue")).toBeVisible({ timeout: 12_000 });
    await expect(first.frame.locator(".cue")).toHaveCount(0);
    await Promise.all([2, 3, 4].map(join));
    await synchronized(group);
    await delay(600);
    const late = await join(5);
    await expect.poll(() => mediaTime(late.video)).toBeGreaterThan(67);
    await synchronized(group);
    await first.leave();
    group.shift();
    await late.video.evaluate((v: HTMLVideoElement) => {
      v.currentTime = 8;
      v.pause();
    });
    await synchronized(group);
    other.network.offline = true;
    await other.refresh();
    await expect(other.status).toHaveText("再接続中");
    await expect(other.video).toHaveJSProperty("paused", true);
    other.network.offline = false;
    await other.refresh();
    await synchronized(group);
    other.network.expire = true;
    await other.refresh();
    await expect.poll(() => other.network.expire).toBe(false);
    await expect(other.status).toHaveText("放送中");
    await synchronized(group);
    await Promise.all(group.map((v) => v.leave()));
  } finally {
    await Promise.all(group.filter((v) => !v.page.isClosed()).map((v) => v.page.close()));
    api.close();
  }
});
