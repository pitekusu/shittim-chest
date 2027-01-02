import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { backend, embed, spread, synchronized, type Viewer } from "./fixtures/activity";

// Opt in locally for a full-length six-decoder run. Functional checks run in normal CI.
const output = process.env.ACTIVITY_RESULTS;
const latency = [30, 20, 30, 40, 60, 80];

if (output && process.env.ACTIVITY_BENCHMARK === "1") {
  test("Activity measures one scheduled broadcast across six screens @desktop", async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(450_000);
    const api = await backend();
    const group: Viewer[] = [];
    try {
      await api.send("fixture", { startsInMs: 12_000 });
      for (const [i, ms] of latency.entries()) {
        const viewer = await embed(
          await browser.newPage({ baseURL, viewport: { width: 960, height: 640 } }),
          api,
          i,
          i < 3 ? "main-chat" : "another-instance",
        );
        group.push(viewer);
        viewer.network.latency = ms;
        const when = viewer.frame.locator("time");
        await expect(when).toBeVisible();
        // A previous click permits audible autoplay. Nothing initiates playback here.
        await when.click();
        await when.evaluate(() => {
          document.addEventListener(
            "playing",
            () => {
              document.body.dataset.firstFrame = String(performance.timeOrigin + performance.now());
            },
            { capture: true, once: true },
          );
        });
      }
      const start = Date.parse((await group[0].frame.locator("time").getAttribute("datetime"))!);
      await Promise.all(
        group.map((v) => expect(v.video).toHaveJSProperty("duration", 246, { timeout: 20_000 })),
      );
      await synchronized(group);
      const startDelay = await Promise.all(
        group.map(async ({ frame }) => {
          const body = frame.locator("body");
          await expect(body).toHaveAttribute("data-first-frame", /\d+/);
          return Number(await body.getAttribute("data-first-frame")) - start;
        }),
      );
      const samples: number[] = [];
      const offset: number[] = [];
      let unavailable = 0;
      // Take quality counters before the server-directed end removes the video node.
      while (Date.now() < start + 244_000) {
        const current = await spread(group);
        if (current.ready) {
          samples.push(current.ms);
          offset.push(Math.max(...current.samples.map((s) => Math.abs(s.media - (s.at - start)))));
        } else unavailable++;
        await delay(200);
      }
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
      await Promise.all(
        group.map((v) =>
          expect(v.frame.getByRole("heading", { name: /ご視聴ありがとう/ })).toBeVisible({
            timeout: 15_000,
          }),
        ),
      );
      await writeFile(
        join(output, "performance.json"),
        JSON.stringify(
          {
            browser: browser.version(),
            latency,
            startDelay,
            samples,
            offset,
            unavailable,
            frames,
          },
          null,
          2,
        ),
      );
      expect(samples.length).toBeGreaterThan(0);
      await Promise.all(group.map((v) => v.leave()));
    } finally {
      await Promise.all(group.filter((v) => !v.page.isClosed()).map((v) => v.page.close()));
      api.close();
    }
  });
}
