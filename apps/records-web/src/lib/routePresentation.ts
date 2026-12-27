import type { CSSProperties } from "react";

export type RouteMotionStyle = CSSProperties & { "--route-motion-delay": string };

export const loadingMessages = {
  archive: "記録を読み込んでいます",
  detail: "記録を開いています",
  gallery: "図鑑を読み込み中…",
} as const;

export function routeMotionDelay(milliseconds: number): RouteMotionStyle {
  return { "--route-motion-delay": `${milliseconds}ms` };
}

export function routeScenePath(pathname: string): string {
  return pathname.startsWith("/gallery/") ? "/gallery" : pathname;
}
