import { expect, test, type Locator } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { backend, embed, seek, spread, synchronized, type Viewer } from "./fixtures/activity";

// Opt in locally for a full-length six-decoder run. Functional checks run in normal CI.
const output = process.env.ACTIVITY_RESULTS;
const latency = [30, 20, 30, 40, 60, 80];

async function arm(video: Locator, event: string) {
  await video.evaluate((media: HTMLVideoElement, name) => {
    delete media.dataset.received;
    media.addEventListener(
      name,
      () => {
        media.dataset.received = String(performance.timeOrigin + performance.now());
      },
      { once: true },
    );
  }, event);
}

async function measure(group: Viewer[], label: string, event: string, position?: number) {
  const host = group[0];
  await host.wake();
  const action =
    position === undefined
      ? host.button(label)
      : host.frame.getByRole("slider", { name: "再生位置" });
  await Promise.all(group.map((v) => arm(v.video, event)));
  await action.evaluate(
    (node, type) => {
      node.addEventListener(
        type,
        () => {
          document.body.dataset.sent = String(performance.timeOrigin + performance.now());
        },
        { capture: true, once: true },
      );
    },
    position === undefined ? "click" : "pointerup",
  );
  if (position === undefined) await action.click();
  else await seek(host, position);
  const sent = Number(await host.frame.locator("body").getAttribute("data-sent"));
  const times = await Promise.all(
    group.map(async ({ video }) => {
      await expect(video).toHaveAttribute("data-received", /.+/, { timeout: 8000 });
      return Number(await video.getAttribute("data-received")) - sent;
    }),
  );
  expect(Math.min(...times)).toBeGreaterThanOrEqual(0);
  return { label, times, lastGuest: Math.max(...times.slice(1)) };
}

if (output && process.env.ACTIVITY_BENCHMARK === "1") {
  test("Activity measures full playback and propagation @desktop", async ({ browser, baseURL }) => {
    test.setTimeout(480_000);
    const api = await backend();
    const group: Viewer[] = [];
    try {
      for (const [i, ms] of latency.entries()) {
        const viewer = await embed(
          await browser.newPage({ baseURL, viewport: { width: 960, height: 640 } }),
          api,
          i,
        );
        group.push(viewer);
        await expect(viewer.video).toHaveJSProperty("duration", 246);
        await viewer.click("消音");
        await viewer.click("音を出す");
        viewer.network.latency = ms;
      }
      await expect(group[0].frame.locator(".count")).toHaveText("6人");
      await delay(1000);
      const actions = [await measure(group, "みんなで再生", "playing")];
      await synchronized(group);
      const samples: number[] = [];
      let unavailable = 0;
      // Bound the window to avoid counting the natural end as a stall.
      const start = performance.now();
      while (performance.now() - start < 242_000) {
        const { ready, ms } = await spread(group);
        if (ready) samples.push(ms);
        else unavailable++;
        await delay(200);
      }
      await Promise.all(
        group.map(({ status }) => expect(status).toHaveText("放送終了", { timeout: 10000 })),
      );
      const frames = await Promise.all(
        group.map(({ video }) =>
          video.evaluate((media: HTMLVideoElement) => {
            const { droppedVideoFrames, totalVideoFrames } = media.getVideoPlaybackQuality();
            const audio = (media as HTMLVideoElement & { webkitAudioDecodedByteCount?: number })
              .webkitAudioDecodedByteCount;
            return { droppedVideoFrames, totalVideoFrames, audio };
          }),
        ),
      );
      const save = () =>
        writeFile(
          join(output, "performance.json"),
          JSON.stringify(
            {
              browser: browser.version(),
              latency,
              samples,
              unavailable,
              frames,
              actions,
            },
            null,
            2,
          ),
        );
      await save();
      actions.push(await measure(group, "もう一度みんなで見る", "playing"));
      for (let i = 0; i < 10; i++) {
        await synchronized(group);
        await delay(500 + 71 * i);
        actions.push(await measure(group, "一時停止", "pause"));
        await delay(380);
        actions.push(await measure(group, "再開", "playing"));
        await synchronized(group);
        await delay(750);
        actions.push(await measure(group, "シーク", "seeked", i % 2 === 0 ? 164000 : 27000));
      }
      await save();
      await Promise.all(group.map((v) => v.leave()));
    } finally {
      await Promise.all(group.filter((v) => !v.page.isClosed()).map((v) => v.page.close()));
      api.close();
    }
  });
}
