import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const web = new URL("../", import.meta.url);
const assets = new URL("public/assets/", web);
const templates = new URL("../../services/records/src/shittim_records/assets/", web);

// Render the actual login cover with its CSS Modules and local fonts. There is no
// running web server, production entry point, or browser in the Lambda bundle.
const [{ output }] = await build({
  configFile: false,
  publicDir: false,
  plugins: [react()],
  logLevel: "warn",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    write: false,
    lib: {
      entry: fileURLToPath(new URL("scripts/og-image.tsx", web)),
      formats: ["iife"],
      name: "ArchivePreview",
    },
  },
});
const script = output.find((asset) => asset.type === "chunk" && asset.isEntry);
const style = output.find((asset) => asset.fileName.endsWith(".css"));
if (!script || !style) throw new Error("og_image_entry_missing");

const browser = await chromium.launch();
let cover, detail, memorial;
try {
  const page = await browser.newPage({
    offline: true,
    colorScheme: "light",
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    viewport: { width: 1200, height: 630 },
  });
  await page.setContent('<!doctype html><html lang="ja"><body><div id="root"></div></body></html>');
  await page.addStyleTag({ content: style.source.toString() });
  await page.addScriptTag({ content: script.code });
  await page.locator("article").last().waitFor({ state: "attached" });
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (
      !document.fonts.check('35px "Delogy"', "SHITTIM CHEST ARCHIVE") ||
      !document.fonts.check('700 72px "LINE Seed JP"', "シッテムの箱") ||
      !document.fonts.check('400 28px "LINE Seed JP"', "議事録") ||
      [...document.fonts].some((face) => face.status === "error")
    )
      throw new Error("og_image_fonts_unavailable");
  });
  cover = await page.locator("#common").screenshot({ animations: "disabled" });
  detail = await page.locator("#detail").screenshot({ animations: "disabled" });
  memorial = await page.locator("#memorial").screenshot({
    animations: "disabled",
    omitBackground: true,
  });
} finally {
  await browser.close();
}

const hash = createHash("sha256").update(cover).digest("hex").slice(0, 12);
const filename = `shittim-chest-archive-og-${hash}.png`;
const pattern = /\/assets\/shittim-chest-archive-og-[a-f0-9]{12}\.png/g;
const entries = [
  "index.html",
  "terms/index.html",
  "privacy-policy/index.html",
  "data-deletion/index.html",
  "design-system/index.html",
  "src/lib/pageMetadata.ts",
];
const updates = await Promise.all(
  entries.map(async (entry) => {
    const path = new URL(entry, web);
    const source = await readFile(path, "utf8");
    const matches = source.match(pattern);
    if (matches?.length !== (entry.endsWith(".html") ? 3 : 1) || new Set(matches).size !== 1)
      throw new Error(`og_image_metadata_contract_mismatch: ${entry}`);
    return [path, source.replaceAll(pattern, `/assets/${filename}`)];
  }),
);
await Promise.all([mkdir(assets, { recursive: true }), mkdir(templates, { recursive: true })]);
await Promise.all([
  writeFile(new URL(filename, assets), cover),
  writeFile(new URL("ogp-book.png", templates), detail),
  writeFile(new URL("memorial-imprint.png", templates), memorial),
  ...updates.map(([path, source]) => writeFile(path, source)),
]);
console.log(`Generated ${filename}, ogp-book.png (1200×630) and memorial-imprint.png (598×196)`);
