import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { LEGAL_CONTACT_EMAIL } from "../src/legalContact.ts";

const origin = "https://shittim.pitekusu.dev";
const output = new URL("../dist/", import.meta.url);
const favicon = await readFile(new URL("../src/assets/shittim-s/seal-ivory.svg", import.meta.url));

async function checkIcon(document) {
  const icons = document.querySelectorAll('link[rel="icon"]');
  assert.equal(icons.length, 1);
  assert.equal(icons[0].type, "image/svg+xml");
  const href = icons[0].getAttribute("href");
  assert.match(href, /^\/assets\/seal-ivory-[\w-]+\.svg$/);
  assert.deepEqual(await readFile(new URL(href.slice(1), output)), favicon);
}

const index = new JSDOM(await readFile(new URL("index.html", output), "utf8")).window;
const image = index.document.querySelector('meta[property="og:image"]').content;
const alt = index.document.querySelector('meta[property="og:image:alt"]').content;
assert.match(
  image,
  /^https:\/\/shittim\.pitekusu\.dev\/assets\/shittim-chest-archive-og-[a-f0-9]{12}\.png$/,
);
assert.match(alt, /Shittim Chest Archive/);
const bytes = await readFile(new URL(new URL(image).pathname.slice(1), output));
const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
assert.equal(image, `${origin}/assets/shittim-chest-archive-og-${digest}.png`);

function checkPreview(document) {
  for (const property of [
    "og:image",
    "og:image:secure_url",
    "og:image:alt",
    "twitter:image",
    "twitter:image:alt",
  ]) {
    const tag = property.startsWith("og:") ? "property" : "name";
    const matches = document.querySelectorAll(`meta[${tag}="${property}"]`);
    assert.equal(matches.length, 1, property);
    assert.equal(matches[0].content, property.endsWith(":alt") ? alt : image, property);
  }
}

const pages = [
  {
    path: "/design-system",
    title: "デザインシステム | シッテムの箱",
    description:
      "紺の布表紙とアカシアの蔵書印。シッテムの箱の装丁を新旧の画面や書体と配色の見本で紹介します。",
  },
  {
    path: "/terms",
    title: "利用規約 | シッテムの箱",
    description:
      "シッテムの箱の利用条件、投稿の取扱い、AIによる討論や画像生成の注意点と問い合わせ窓口。",
  },
  {
    path: "/privacy-policy",
    title: "プライバシーポリシー | シッテムの箱",
    description:
      "シッテムの箱のDiscord Botとアクティビティ、議事録Web、Androidアプリで扱う情報、AIへの送信、公開範囲、保存期間と削除の方法。",
  },
  {
    path: "/data-deletion",
    title: "データ削除の申請 | シッテムの箱",
    description: "シッテムの箱のデータ削除を、ログイン不要でメール申請できます。",
  },
];

const documents = new Map();
for (const page of pages) {
  const html = await readFile(new URL(`${page.path.slice(1)}/index.html`, output), "utf8");
  // Parse the actual build output without executing scripts, as a preview crawler does.
  const window = new JSDOM(html).window;
  const { document } = window;
  assert.equal(document.title, page.title, `${page.path} initial title`);
  await checkIcon(document);
  assert.equal(
    document.querySelector('link[rel="canonical"]')?.getAttribute("href"),
    `${origin}${page.path}`,
  );
  for (const [selector, value] of [
    ['meta[name="description"]', page.description],
    ['meta[property="og:title"]', page.title],
    ['meta[property="og:description"]', page.description],
    ['meta[property="og:url"]', `${origin}${page.path}`],
    ['meta[name="twitter:title"]', page.title],
    ['meta[name="twitter:description"]', page.description],
  ]) {
    assert.equal(document.querySelectorAll(selector).length, 1, `${page.path} unique ${selector}`);
    assert.equal(
      document.querySelector(selector)?.getAttribute("content"),
      value,
      `${page.path} ${selector}`,
    );
  }
  checkPreview(document);
  assert.ok(document.querySelector('script[type="module"][src]'), `${page.path} application entry`);
  if (page.path === "/design-system") {
    window.close();
    continue;
  }
  documents.set(page.path, document);
  const main = document.querySelector("noscript main");
  assert.equal(main?.querySelector("h1")?.textContent, page.title.split(" | ")[0]);
  assert.ok(main.textContent.includes("pitekusu"));
  assert.ok(main.textContent.includes(LEGAL_CONTACT_EMAIL));
  assert.ok(
    main.querySelector('a[href^="mailto:"]')?.href.startsWith(`mailto:${LEGAL_CONTACT_EMAIL}`),
  );
  assert.doesNotMatch(main.textContent, /TODO|TBD|未定稿|arn:aws:|[0-9]{12,}|\/home\//u);
  assert.equal(
    document.querySelectorAll("noscript nav[aria-label='利用者向けの案内'] a").length,
    3,
  );
  const ids = Array.from(document.querySelectorAll("[id]"), (node) => node.id);
  assert.equal(ids.length, new Set(ids).size);
}

for (const [path, document] of documents) {
  for (const link of document.querySelectorAll("noscript a")) {
    const url = new URL(link.getAttribute("href"), origin + path);
    if (url.protocol === "mailto:") {
      assert.equal(url.pathname, LEGAL_CONTACT_EMAIL);
      continue;
    }
    assert.equal(url.protocol, "https:");
    if (url.origin !== origin) continue;
    const destination = documents.get(url.pathname);
    assert.ok(destination, url.href);
    if (url.hash) assert.ok(destination.getElementById(url.hash.slice(1)), url.href);
  }
}
for (const document of documents.values()) document.defaultView.close();
checkPreview(index.document);
assert.equal(index.document.title, "シッテムの箱 議事録 | SHITTIM CHEST ARCHIVE");
await checkIcon(index.document);
assert.equal(
  index.document.querySelector('link[rel="canonical"]')?.getAttribute("href"),
  `${origin}/`,
);
index.close();
console.log("Verified initial metadata for all public HTML pages without JavaScript");
