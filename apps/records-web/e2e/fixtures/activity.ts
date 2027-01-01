import { expect, type Locator, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

interface ApiResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

// Drive the real Python handler over stdio. Only Discord and storage are fakes.
export async function backend() {
  const child = spawn("uv", ["run", "--frozen", "python", "tests/activity_fixture.py"], {
    cwd: resolve("../../services/records"),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ready = await lines.next();
  expect(ready.value).toBe("ready");
  return {
    async send(path: string, body: unknown): Promise<ApiResponse> {
      child.stdin.write(JSON.stringify({ path, body }) + "\n");
      const response = await lines.next();
      if (response.done) throw new Error("Activity fixture stopped");
      return JSON.parse(response.value);
    },
    close() {
      child.stdin.end();
    },
  };
}

export type Backend = Awaited<ReturnType<typeof backend>>;
export type Viewer = Awaited<ReturnType<typeof embed>>;

export async function embed(
  page: Page,
  api: Backend,
  index: number,
  instance = "party",
  mobile = false,
) {
  const network = { offline: false, latency: 0, left: false, expire: false };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await page.route("**/activity/api/*", async (route) => {
    const path = new URL(route.request().url()).pathname.split("/").pop()!;
    if (network.offline) return route.abort("internetdisconnected");
    if (network.expire && path === "state") {
      network.expire = false;
      return route.fulfill({ status: 401, json: {} });
    }
    if (network.latency) await delay(network.latency);
    const { statusCode, body, headers } = await api.send(path, route.request().postDataJSON());
    if (network.latency) await delay(network.latency);
    if (path === "leave" && statusCode === 200) network.left = true;
    await route.fulfill({ status: statusCode, headers, body });
  });
  // Exercise the installed SDK's actual postMessage transport, not a test branch in the app.
  await page.addInitScript((number) => {
    if (window !== window.parent) return;
    const viewer = "viewer" + number;
    window.addEventListener("message", (event) => {
      const child = document.querySelector("iframe")?.contentWindow;
      if (event.origin !== location.origin || !child || event.source !== child) return;
      const [op, request] = event.data;
      const { cmd, args, nonce } = request;
      if (op === 0) {
        child.postMessage(
          [
            1,
            {
              cmd: "DISPATCH",
              evt: "READY",
              nonce: null,
              data: { v: 1, config: { api_endpoint: location.origin, environment: "local" } },
            },
          ],
          location.origin,
        );
        return;
      }
      if (op !== 1) return;
      if (cmd === "AUTHORIZE") {
        if (
          args.scope.join() !== "identify" ||
          args.code_challenge_method !== "S256" ||
          args.code_challenge.length !== 43
        )
          throw new Error("Invalid OAuth configuration");
        child.postMessage([1, { cmd, evt: null, nonce, data: { code: viewer } }], location.origin);
      } else if (cmd === "AUTHENTICATE" && args.access_token === viewer) {
        const data = {
          access_token: viewer,
          user: { username: viewer, discriminator: "0", id: String(number), public_flags: 0 },
          scopes: ["identify"],
          expires: new Date(Date.now() + 60000).toISOString(),
          application: { id: location.hostname.split(".")[0], name: "Local", description: "" },
        };
        child.postMessage([1, { cmd, evt: null, nonce, data }], location.origin);
      }
    });
  }, index);
  const query = new URLSearchParams({
    frame_id: "test",
    instance_id: instance,
    platform: mobile ? "mobile" : "desktop",
  });
  await page.route("**/local-host", (route) =>
    route.fulfill({
      contentType: "text/html",
      body:
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<iframe style="position:fixed;inset:0;width:100%;height:100%;border:0" allow="autoplay; fullscreen" ' +
        'src="/activity/?' +
        query +
        '"></iframe>',
    }),
  );
  await page.goto("/local-host");
  const frame = page.frameLocator("iframe");
  const video = frame.locator("video");
  const button = (name: string) => frame.getByRole("button", { name, exact: true });
  const status = frame.locator(".status");
  const wake = () => frame.locator(".picture").dispatchEvent("pointermove");
  const click = async (name: string) => {
    await wake();
    await button(name).click();
  };
  const leave = async () => {
    await video.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await expect.poll(() => network.left).toBe(true);
    await page.close();
    expect(errors).toEqual([]);
  };
  return { page, frame, video, button, status, network, errors, wake, click, leave };
}

export async function seek(viewer: Viewer, positionMs: number) {
  await viewer.wake();
  const slider = viewer.frame.getByRole("slider", { name: "再生位置" });
  await expect(slider).toBeEnabled();
  await slider.fill(String(positionMs));
  await expect(slider).toHaveValue(String(positionMs));
  const accepted = viewer.page.waitForResponse("**/activity/api/control", { timeout: 5000 });
  await slider.dispatchEvent("pointerup");
  expect((await accepted).status()).toBe(200);
}

export async function mediaTime(video: Locator) {
  return video.evaluate((v: HTMLVideoElement) => v.currentTime);
}

export async function spread(group: Viewer[]) {
  const samples = await Promise.all(
    group.map(({ video }) =>
      video.evaluate((media: HTMLVideoElement) => ({
        media: media.currentTime * 1000,
        at: performance.timeOrigin + performance.now(),
        speed: media.paused ? 0 : media.playbackRate,
        ready: !media.seeking && media.readyState >= 2,
        seeking: media.seeking,
        state: media.readyState,
        error: media.error?.code,
      })),
    ),
  );
  const at = Math.max(...samples.map((v) => v.at));
  const values = samples.map((v) => v.media + (at - v.at) * v.speed);
  return {
    ms: Math.max(...values) - Math.min(...values),
    ready: samples.every((v) => v.ready && v.speed > 0),
    samples,
  };
}

export async function synchronized(group: Viewer[]) {
  await expect
    .poll(
      async () => {
        const { ms, ready, samples } = await spread(group);
        if (ready && ms < 500) return "synchronized";
        // Only decoder state from synthetic viewers, no SDK frames or room credentials.
        return samples.map(({ media, speed, seeking, state, error }) => ({
          positionMs: Math.round(media),
          speed,
          seeking,
          state,
          error,
        }));
      },
      { timeout: 12000 },
    )
    .toEqual("synchronized");
}
