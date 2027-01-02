import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

test.use({ reducedMotion: "reduce" });
// Avoid running two high-resolution WebGL scenes at once on software-rendered CI.
test.describe.configure({ mode: "default" });

const model = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const option = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true });

async function drawn(page: Page, label: string) {
  await expect(model(page, label)).toHaveAttribute("aria-pressed", "true");
  const name = label === "プラナ" || label === "安倍晋三" ? label : label + "アロナ";
  await expect(page.getByLabel(name + "の3Dモデル")).toBeVisible({ timeout: 20000 });
  await expect(option(page, "モーション")).toBeEnabled();
  await expect(page.getByRole("slider", { name: "再生位置" })).not.toHaveValue("0", {
    timeout: 20000,
  });
  await expect(page.getByRole("alert")).toHaveCount(0);
}

async function openPublicViewer(page: Page) {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 960, height: 640 });
  const assets: string[] = [];
  const api: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      /WebGL|Shader Error|Content Security Policy/i.test(message.text())
    )
      errors.push(message.text());
  });
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith(".bin")) assets.push(path);
    if (path.startsWith("/api/")) api.push(path);
  });
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/arona", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        "content-security-policy":
          "default-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; script-src 'self'; style-src 'self'",
      },
    });
  });
  await page.goto("/arona");
  await drawn(page, "初代");
  await expect(page).toHaveTitle("アロナ | シッテムの箱");
  expect(assets).toEqual([expect.stringMatching(/\/original-.*\.bin$/)]);
  await page.locator("canvas").evaluate((element) => {
    element.dataset.initial = "yes";
  });
  return { assets, api, errors };
}

test("the full episode shares the intro with the old cut and remembers later scenes @desktop", async ({
  page,
}) => {
  const movies = new Set<string>();
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith(".mp4")) movies.add(path);
  });
  const { assets, api, errors } = await openPublicViewer(page);
  await model(page, "2代目").click();
  await drawn(page, "2代目");
  await option(page, "背景").selectOption("2");
  await model(page, "顔").click();
  const link = page.getByRole("link", { name: /動画を見る/ });
  await expect(link).toHaveAttribute("href", "/arona?movie=opening");
  await expect(link).toHaveAccessibleName(/クリスマス特別編（4分06秒）/);
  expect(movies.size).toBe(0);
  await link.click();
  const dialog = page.getByRole("dialog", { name: "アロプラ安倍ちゃんねる" });
  const video = dialog.locator("video");
  await expect(video).toHaveAttribute("src", /christmas-.*\.mp4$/);
  await expect(video).toHaveAttribute("poster", /christmas-.*\.webp$/);
  await expect(video).toHaveJSProperty("videoWidth", 1920);
  await expect(video).toHaveJSProperty("videoHeight", 1080);
  await expect(video).toHaveJSProperty("duration", 246);
  await expect(video).toHaveJSProperty("paused", false);
  expect(movies.size).toBe(1);
  await video.evaluate((player: HTMLVideoElement) => {
    player.pause();
    player.currentTime = 3;
    player.textTracks[0].mode = "showing";
  });
  await expect
    .poll(() => video.evaluate((player: HTMLVideoElement) => player.textTracks[0].cues?.length))
    .toBe(83);
  await expect(option(page, "動画の画質")).toHaveCount(0);
  const cuts = option(page, "再生する動画");
  await cuts.selectOption("original");
  await expect(video).toHaveAttribute("src", /opening-original-.*\.mp4$/);
  await expect(video).toHaveJSProperty("videoWidth", 1920, { timeout: 15000 });
  await expect(video).toHaveJSProperty("duration", 12);
  await expect(video).toHaveJSProperty("paused", true);
  await expect(video).toHaveJSProperty("currentTime", 3);
  await expect
    .poll(() =>
      video.evaluate((player: HTMLVideoElement) => {
        const track = player.textTracks[0];
        return [track.mode, (track.cues?.[1] as VTTCue | undefined)?.text];
      }),
    )
    .toEqual(["showing", "（効果音）アロナの字幕「こんにちアロナ！」"]);
  expect(movies.size).toBe(2);
  await cuts.selectOption("current");
  await expect(video).toHaveJSProperty("currentTime", 3);
  await video.evaluate((player: HTMLVideoElement) => {
    player.currentTime = 240.5;
  });
  const lastLine = () =>
    video.evaluate(
      (player: HTMLVideoElement) =>
        (player.textTracks[0].activeCues?.[0] as VTTCue | undefined)?.text,
    );
  await expect.poll(lastLine).toBe("シンゾー「そっちも一周！？」");
  await cuts.selectOption("original");
  await expect(video).toHaveAttribute("src", /opening-original-.*\.mp4$/);
  await expect(video).toHaveJSProperty("currentTime", 0);
  await cuts.selectOption("current");
  await expect(video).toHaveJSProperty("currentTime", 240.5);
  await expect(video).toHaveJSProperty("paused", true);
  await expect.poll(lastLine).toBe("シンゾー「そっちも一周！？」");
  await page.keyboard.press("Escape");
  await expect(link).toBeFocused();
  await expect(page).toHaveURL(/\/arona$/);
  await expect(page.locator("video")).toHaveCount(0);
  await drawn(page, "2代目");
  await expect(option(page, "背景")).toHaveValue("2");
  await expect(model(page, "顔")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("canvas")).toHaveAttribute("data-initial", "yes");
  expect(assets).toHaveLength(2);
  expect(api).toEqual([]);
  expect(errors).toEqual([]);
});

test("the opening animates three existing models and switches voices without rebuilding the stage @desktop", async ({
  page,
}) => {
  const { assets, api, errors } = await openPublicViewer(page);
  const requests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/\.(m4a|mp4)$/.test(path)) requests.push(path);
  });
  const link = page.getByRole("link", { name: /3Dで見る/ });
  await expect(link).toHaveAttribute("href", "/arona?movie=opening&mode=3d");
  await link.click();
  const dialog = page.getByRole("dialog");
  const play = dialog.getByRole("button", { name: "再生", exact: true });
  await expect(play).toBeEnabled({ timeout: 45000 });
  const surface = dialog.locator("canvas");
  const audio = dialog.locator("audio");
  await expect(audio).toHaveJSProperty("paused", true);
  await expect(audio).toHaveJSProperty("duration", 12);
  await expect(dialog.locator("video")).toHaveCount(0);
  expect(assets.slice(1)).toEqual([
    expect.stringMatching(/\/opening-motion-.*\.bin$/),
    expect.stringMatching(/\/third-(?!hd-).*\.bin$/),
    expect.stringMatching(/\/plana-(?!hd-).*\.bin$/),
    expect.stringMatching(/\/abe-.*\.bin$/),
  ]);
  const first = await surface.evaluate((element: HTMLCanvasElement) =>
    element.toDataURL("image/jpeg"),
  );
  await surface.press("ArrowRight");
  await expect
    .poll(
      () =>
        surface.evaluate(
          (element: HTMLCanvasElement, src) => element.toDataURL("image/jpeg") !== src,
          first,
        ),
      { timeout: 10000 },
    )
    .toBe(true);
  // Seek out of the poster first, then play the actual intro and first greeting.
  const seek = dialog.getByRole("slider");
  await seek.press("ArrowRight");
  await expect(audio).toHaveJSProperty("currentTime", 0.01);
  await seek.press("Home");
  await expect(audio).toHaveJSProperty("currentTime", 0);
  await option(page, "3D版のカメラ").selectOption("plana");
  await option(page, "3D版の再生速度").selectOption("0.5");
  await model(page, "消音").click();
  await play.click();
  await expect(audio).toHaveJSProperty("paused", false);
  await expect
    .poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime), { timeout: 20000 })
    .toBeGreaterThan(1.6);
  await dialog.getByRole("button", { name: "一時停止" }).press("Space");
  await expect(audio).toHaveJSProperty("paused", true);
  const time = await audio.evaluate((a: HTMLAudioElement) => a.currentTime);
  expect(time).toBeLessThan(12);
  await option(page, "オープニングの比較").selectOption("original");
  await expect(audio).toHaveAttribute("src", /opening-original-.*\.m4a$/);
  await expect(audio).toHaveJSProperty("currentTime", time);
  await expect(audio).toHaveJSProperty("paused", true);
  await expect(option(page, "3D版のカメラ")).toHaveValue("plana");
  await model(page, "字幕と演出").click();
  await expect(model(page, "字幕と演出")).toHaveAttribute("aria-pressed", "false");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(assets).toHaveLength(5);
  expect(requests.some((p) => p.endsWith(".mp4"))).toBe(false);
  await model(page, "動画を見る").click();
  const video = dialog.locator("video");
  await expect(video).toHaveAttribute("src", /opening-original-.*\.mp4$/);
  await expect(video).toHaveJSProperty("currentTime", time);
  await expect(video).toHaveJSProperty("playbackRate", 0.5);
  await expect(video).toHaveJSProperty("muted", true);
  await expect(audio).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(link).toBeFocused();
  await expect(page).toHaveURL(/\/arona$/);
  await drawn(page, "初代");
  expect(api).toEqual([]);
  expect(errors).toEqual([]);
});

test("the opening offers HD when 3D data is unavailable on a phone @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route("**/opening-motion-*.bin", (route) => route.abort());
  await page.goto("/arona?movie=opening&mode=3d&version=original");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("動画版");
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: "再試行" })).toBeVisible();
  await model(page, "動画を見る").click();
  await expect(dialog.locator("video")).toHaveAttribute("src", /opening-original-.*\.mp4$/);
  await model(page, "動画を閉じる").click();
  await expect(page).toHaveURL(/\/arona$/);
});

test("the episode link waits for playback, fits a phone and retries independently of 3D @mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route("**/*.bin", (route) => route.abort());
  await page.route("**/*.mp4", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto("/arona?movie=opening");
  await expect(page).toHaveTitle(/クリスマス特別編/);
  const dialog = page.getByRole("dialog", { name: "アロプラ安倍ちゃんねる" });
  const video = dialog.locator("video");
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(video).toHaveJSProperty("paused", true);
  await expect(video).toHaveJSProperty("readyState", 0);
  await expect(video).toHaveJSProperty("playsInline", true);
  await model(page, "動画を閉じる").click();
  await expect(page).toHaveURL(/\/arona$/);
  await expect(page.getByRole("alert")).toContainText("モデルを読み込めませんでした");
  await page.getByRole("link", { name: /動画を見る/ }).click();
  await expect(dialog.getByRole("alert")).toContainText("動画を再生できませんでした");
  await dialog.getByRole("button", { name: "再試行" }).click();
  await expect(video).toHaveJSProperty("videoWidth", 1920);
  await expect(video).toHaveJSProperty("duration", 246);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await page.goBack();
  await expect(dialog).toHaveCount(0);
});

test("the public viewer opens on the first model and renders all generations on one canvas @desktop", async ({
  page,
}) => {
  const { assets, api, errors } = await openPublicViewer(page);
  await expect(option(page, "モーション").locator("option")).toHaveCount(2);
  await expect(model(page, "再生")).toBeVisible();
  await page.locator("canvas").press("2");
  await expect(option(page, "モーション")).toHaveValue("Wave");
  await page.locator("canvas").press("1");
  await expect(option(page, "モーション")).toHaveValue("Idle");
  await expect(option(page, "背景")).toHaveValue("0");
  await option(page, "背景").selectOption("2");
  await option(page, "再生速度").selectOption("0.5");
  await model(page, "2代目").click();
  await drawn(page, "2代目");
  await expect(option(page, "モーション").locator("option")).toHaveCount(6);
  await option(page, "モーション").selectOption("Nod");
  await expect(option(page, "モーション")).toHaveValue("Nod");
  await expect(model(page, "表情とヘイロー")).toHaveCount(0);

  await model(page, "3代目").click();
  await drawn(page, "3代目");
  expect(assets.slice(1)).toEqual([
    expect.stringMatching(/\/second-.*\.bin$/),
    expect.stringMatching(/\/third-hd-.*\.bin$/),
  ]);
  await expect(page.locator("canvas")).toHaveAttribute("data-initial", "yes");
  await expect(option(page, "モーション")).toHaveValue("Portrait");
  await expect(option(page, "背景")).toHaveValue("2");
  await expect(option(page, "再生速度")).toHaveValue("0.5");
  await model(page, "表示設定").click();
  await expect(option(page, "3代目のモデル")).toHaveValue("hd");
  await expect(option(page, "描画品質")).toHaveValue("fine");
  await expect(option(page, "質感")).toHaveCount(0);
  await expect(option(page, "布の織り目")).toHaveValue("1");
  await page.keyboard.press("Escape");
  await page.locator("canvas").press("b");
  await model(page, "カメラ").click();
  await expect(model(page, "後ろ髪")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await page.locator("canvas").press("r");
  await expect(model(page, "全身")).toHaveAttribute("aria-pressed", "true");
  await page.locator("canvas").press("e");
  await expect(option(page, "表情").locator("option")).toHaveCount(22);
  await expect(option(page, "ヘイロー").locator("option")).toHaveCount(9);
  await model(page, "目が星").click();
  await expect(option(page, "表情")).toHaveValue("Love");
  await option(page, "ヘイロー").selectOption("Drip");
  await page.keyboard.press("Escape");
  await model(page, "初代").click();
  await drawn(page, "初代");
  await expect(model(page, "表情とヘイロー")).toHaveCount(0);
  await model(page, "2代目").click();
  await drawn(page, "2代目");
  await page.reload();
  await drawn(page, "初代");
  expect(api).toEqual([]);
  expect(errors).toEqual([]);
});

test("switching between Arona and Plana keeps shared settings and resets model-specific ones @desktop", async ({
  page,
}) => {
  const { assets, api, errors } = await openPublicViewer(page);
  await option(page, "背景").selectOption("2");
  await option(page, "再生速度").selectOption("0.5");
  await model(page, "3代目").click();
  await drawn(page, "3代目");
  await page.locator("canvas").press("e");
  await model(page, "目が星").click();
  await option(page, "ヘイロー").selectOption("Drip");
  await page.keyboard.press("Escape");
  // The two GLBs list their shared expressions in different positions.
  await model(page, "プラナ").click();
  await drawn(page, "プラナ");
  expect(assets.at(-1)).toMatch(/\/plana-hd-.*\.bin$/);
  await expect(page.locator("canvas")).toHaveAttribute("data-initial", "yes");
  await expect(page).toHaveTitle("プラナ | シッテムの箱");
  await expect(option(page, "モーション").locator("option")).toHaveCount(7);
  await expect(option(page, "モーション")).toHaveValue("Portrait");
  await expect(option(page, "背景")).toHaveValue("2");
  await expect(option(page, "再生速度")).toHaveValue("0.5");
  await page.locator("canvas").press("e");
  await expect(option(page, "表情").locator("option")).toHaveCount(25);
  await expect(model(page, "目が星")).toHaveAttribute("aria-pressed", "true");
  await expect(option(page, "ヘイロー")).toHaveValue("Drip");
  await expect(option(page, "ヘイロー").locator("option")).toContainText(["紅い輪", "金色の光"]);
  await option(page, "表情").selectOption({ label: "照れ笑い" });
  await expect(option(page, "ヘイロー")).toHaveValue("");
  await page.keyboard.press("Escape");
  await page.locator("canvas").press("i");
  await model(page, "カメラ").click();
  await expect(model(page, "目元")).toHaveAttribute("aria-pressed", "true");
  await expect(model(page, "クジラ")).toHaveCount(0);
  await model(page, "刻印").click();
  await model(page, "表示設定").click();
  await expect(option(page, "プラナのモデル")).toHaveValue("hd");
  await expect(option(page, "質感")).toHaveCount(0);
  await expect(option(page, "布の織り目")).toHaveValue("1");
  await option(page, "プラナのモデル").selectOption("lite");
  await page.keyboard.press("Escape");
  await drawn(page, "プラナ");
  expect(assets.at(-1)).toMatch(/\/plana-(?!hd-).*\.bin$/);
  await page.locator("canvas").press("e");
  await expect(option(page, "表情")).toHaveValue("Shy");
  await page.keyboard.press("Escape");
  await model(page, "3代目").click();
  await drawn(page, "3代目");
  await expect(model(page, "全身")).toHaveAttribute("aria-pressed", "true");
  await page.locator("canvas").press("e");
  await expect(option(page, "表情")).toHaveValue("Auto");
  await page.keyboard.press("Escape");

  await model(page, "2代目").click();
  await drawn(page, "2代目");
  await expect(page.locator("canvas")).toHaveAttribute("data-initial", "yes");
  expect(api).toEqual([]);
  expect(errors).toEqual([]);
});

async function openPortrait(page: Page) {
  const { assets, api, errors } = await openPublicViewer(page);
  const canvas = page.locator("canvas");
  await option(page, "再生速度").selectOption("0.5");
  await option(page, "背景").selectOption("2");
  await model(page, "安倍晋三").click();
  await drawn(page, "安倍晋三");
  await expect(page).toHaveTitle("安倍晋三 | シッテムの箱");
  expect(assets.slice(1)).toEqual([expect.stringMatching(/\/abe-.*\.bin$/)]);
  await expect(canvas).toHaveAttribute("data-initial", "yes");
  await expect(option(page, "モーション").locator("option")).toHaveCount(9);
  await expect(option(page, "モーション")).toHaveValue("Portrait");
  await expect(option(page, "再生速度")).toHaveValue("0.5");
  await expect(option(page, "背景")).toHaveValue("2");
  return { canvas, api, errors };
}

test("the walking portrait keeps the jacket in frame and accepts clothing changes @desktop", async ({
  page,
}) => {
  const { canvas, api, errors } = await openPortrait(page);
  await canvas.press("8");
  await expect(option(page, "モーション")).toHaveValue("Stride");
  await canvas.press("s");
  await model(page, "カメラ").click();
  await expect(model(page, "上着の裾")).toHaveAttribute("aria-pressed", "true");
  await model(page, "襟元").click();
  await model(page, "表示設定").click();
  await option(page, "ネクタイ").selectOption("1");
  await option(page, "襟章").selectOption("hide");
  await expect(option(page, "照明")).toHaveValue("studio");
  await option(page, "照明").selectOption("rim");
  await expect(option(page, "ネクタイ")).toHaveValue("1");
  await expect(option(page, "襟章")).toHaveValue("hide");
  await expect(option(page, "照明")).toHaveValue("rim");
  await page.keyboard.press("Escape");
  await expect(option(page, "モーション")).toHaveValue("Stride");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(api).toEqual([]);
  expect(errors).toEqual([]);
});

test("the portrait supports manual expressions, the original walk and switching back @desktop", async ({
  page,
}) => {
  const { canvas, api, errors } = await openPortrait(page);
  await model(page, "顔").click();
  await canvas.press("e");
  await expect(option(page, "表情").locator("option")).toHaveCount(6);
  await expect(option(page, "ヘイロー")).toHaveCount(0);
  await option(page, "表情").selectOption("Happy");
  const smile = page.getByRole("slider", { name: "口角" });
  await expect(smile).toHaveValue("77");
  await smile.press("ArrowLeft");
  await expect(option(page, "表情")).toHaveValue("Custom");
  await page.keyboard.press("Escape");
  await canvas.press("9");
  await expect(option(page, "モーション")).toHaveValue("Walk");
  await canvas.press("s");
  await model(page, "カメラ").click();
  await expect(model(page, "上着の裾")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await model(page, "初代").click();
  await drawn(page, "初代");
  await expect(model(page, "全身")).toHaveAttribute("aria-pressed", "true");
  await expect(model(page, "表情")).toHaveCount(0);
  await expect(canvas).toHaveAttribute("data-initial", "yes");
  expect(api).toEqual([]);
  expect(errors).toEqual([]);
});

test("a late download cannot replace the selected generation, and failed loads can be retried @mobile", async ({
  page,
}) => {
  const finish = Promise.withResolvers<void>();
  await page.route("**/third-hd-*.bin", async (route) => {
    await finish.promise;
    await route.abort();
  });
  await page.goto("/arona");
  await drawn(page, "初代");
  const pending = page.waitForRequest("**/third-hd-*.bin");
  await model(page, "3代目").click();
  await pending;
  await expect(model(page, "軽量版に切り替える")).toBeVisible();
  const plana = Promise.withResolvers<void>();
  await page.route("**/plana-hd-*.bin", async (route) => {
    await plana.promise;
    await route.abort();
  });
  const next = page.waitForRequest("**/plana-hd-*.bin");
  await model(page, "プラナ").click();
  await next;
  finish.resolve();
  await expect(model(page, "軽量版に切り替える")).toBeVisible();
  await model(page, "初代").click();
  plana.resolve();
  await drawn(page, "初代");
  await page.route("**/second-*.bin", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await model(page, "2代目").click();
  await expect(page.getByRole("alert")).toContainText("モデルを読み込めませんでした");
  await model(page, "再試行").click();
  await drawn(page, "2代目");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.setViewportSize({ width: 320, height: 568 });
  for (const label of ["初代", "2代目", "3代目", "プラナ", "安倍晋三", "画像を保存"]) {
    await expect(model(page, label)).toBeInViewport({ ratio: 1 });
  }
  // A visible button may still be hidden under its neighbour.
  const buttons = await page.locator("header a, header button").evaluateAll((items) =>
    items
      .map((item) => item.getBoundingClientRect())
      .filter((box) => box.width > 0)
      .map(({ left, right }) => ({ left, right })),
  );
  for (const [index, button] of buttons.entries()) {
    if (index > 0) expect(button.left).toBeGreaterThanOrEqual(buttons[index - 1].right);
  }
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(model(page, "再生")).toBeInViewport({ ratio: 1 });
  await expect(model(page, "表示設定")).toBeInViewport({ ratio: 1 });
});
