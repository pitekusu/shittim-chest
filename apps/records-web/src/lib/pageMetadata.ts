import type { RecordDetailResponse } from "../api/types";

const COMMON_TITLE = "シッテムの箱 議事録";
export const ARCHIVE_TITLE = `${COMMON_TITLE} | SHITTIM CHEST ARCHIVE`;

const ORIGIN = "https://shittim.pitekusu.dev";
const COMMON_IMAGE = `${ORIGIN}/assets/shittim-chest-archive-og-09c58d62fd32.png`;
const COMMON_ALT =
  "シッテムの箱 議事録。紺の布表紙の隣に、アカシアの木陰に立つ3人の蔵書印と英字 Shittim Chest Archive。";
const COMMON_DESCRIPTION =
  "アロナ、プラナ、安倍晋三AIの議論を収録。本文を読めるのは対象サーバーの先生です。";

// Match RecordPreview's public limits without splitting emoji or combining marks.
const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

function previewText(value: string, limit: number): string {
  const text = value.replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}\s]+/gu, " ").trim();
  const parts: string[] = [];
  for (const { segment } of graphemes.segment(text)) {
    if (parts.length === limit) return parts.slice(0, -1).join("") + "…";
    parts.push(segment);
  }
  return text;
}

function meta(key: string, content: string): void {
  const attr = key.startsWith("og:") ? "property" : "name";
  const matches = document.head.querySelectorAll<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  const element = matches[0] ?? document.createElement("meta");
  matches.forEach((match, index) => {
    if (index > 0) match.remove();
  });
  element.setAttribute(attr, key);
  element.content = content;
  if (!element.isConnected) document.head.append(element);
}

export function setPublicPageMetadata(title: string, path: string, description: string): void {
  setPageMetadata();
  const pageTitle = `${title} | シッテムの箱`;
  document.title = pageTitle;
  const url = `${ORIGIN}${path}`;
  const canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (canonical) canonical.href = url;
  for (const [key, value] of Object.entries({
    description,
    "og:title": pageTitle,
    "og:description": description,
    "og:url": url,
    "twitter:title": pageTitle,
    "twitter:description": description,
  }))
    meta(key, value);
}

export function setPageMetadata(record?: RecordDetailResponse): void {
  const preview = record?.ogImageUrl ? record : undefined;
  const question = preview ? previewText(preview.question, 160) : undefined;
  const title = preview ? `${question}｜${COMMON_TITLE}` : COMMON_TITLE;
  const description = preview
    ? `依頼者　${previewText(preview.requester.displayName, 80)}　／　${new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric" }).format(new Date(preview.completedAt))}完了`
    : COMMON_DESCRIPTION;
  const alt = question
    ? `${COMMON_TITLE}。${question}　${description}。Shittim Chest Archive。`
    : COMMON_ALT;
  const url = preview ? `${ORIGIN}/records/${preview.recordId}` : `${ORIGIN}/`;
  const image = preview?.ogImageUrl ?? COMMON_IMAGE;
  document.title = preview ? title : ARCHIVE_TITLE;
  const canonical =
    document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]') ??
    document.createElement("link");
  canonical.rel = "canonical";
  canonical.href = url;
  if (!canonical.isConnected) document.head.append(canonical);
  for (const [key, value] of Object.entries({
    description,
    "og:title": title,
    "og:description": description,
    "og:type": preview ? "article" : "website",
    "og:url": url,
    "og:image": image,
    "og:image:secure_url": image,
    "og:image:alt": alt,
    "og:image:width": "1200",
    "og:image:height": "630",
    "og:image:type": "image/png",
    "twitter:card": "summary_large_image",
    "twitter:title": title,
    "twitter:description": description,
    "twitter:image": image,
    "twitter:image:alt": alt,
    "og:site_name": COMMON_TITLE,
    "og:locale": "ja_JP",
  }))
    meta(key, value);
  if (preview) meta("robots", "noindex, nofollow");
  else document.head.querySelector('meta[name="robots"]')?.remove();
}
