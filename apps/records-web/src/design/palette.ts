export const pigments = [
  ["reading-surface", "記録を読む紙"],
  ["ink-900", "本文"],
  ["ink-600", "注釈と日付"],
  ["link", "リンク"],
  ["sheet-paper", "集計の紙"],
  ["sheet-heading", "集計の見出し"],
  ["sheet-ink", "集計の本文"],
  ["sheet-muted", "集計の日時"],
  ["sheet-link", "集計のリンクとフォーカス"],
  ["sheet-gold", "首位と王冠"],
  ["book-cover", "紺布の地色"],
  ["book-spine", "背表紙"],
  ["book-title", "表紙の題字"],
  ["book-imprint", "紺布と暗い紙の蔵書印（白藍）"],
  ["book-navy", "生成りの紙の蔵書印（濃紺）"],
  ["book-foil", "表紙の「議事録」"],
  ["book-current", "今いる章"],
  ["book-marker", "しおり"],
  ["persona-cyan", "アロナ"],
  ["persona-pink", "プラナ"],
  ["persona-lavender", "安倍晋三AI"],
] as const;

type Pigment = (typeof pigments)[number][0];

export function readPalette(paper: HTMLElement, volume: HTMLElement) {
  const read = (element: HTMLElement, token: Pigment) => {
    const raw = getComputedStyle(element)
      .getPropertyValue("--records-" + token)
      .trim()
      .toUpperCase();
    // 高コントラスト時の白などは3桁の短縮形。未知の形式は黒として扱わない。
    const hex = raw.replace(/^#([\dA-F])([\dA-F])([\dA-F])$/, "#$1$1$2$2$3$3");
    if (!/^#[\dA-F]{6}$/.test(hex)) return null;
    const rgb = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    const [r, g, b] = rgb.map((channel) => {
      const v = channel / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return {
      hex,
      rgb: "rgb(" + rgb.join(", ") + ")",
      brightness: 0.2126 * r + 0.7152 * g + 0.0722 * b,
    };
  };
  return [
    ...pigments.map(([token, label]) => ({ token, label, value: read(paper, token) })),
    { token: "volume", label: "この本の紙", value: read(volume, "reading-surface") },
    { token: "text", label: "この本の本文", value: read(volume, "ink-900") },
  ];
}

export type Palette = ReturnType<typeof readPalette>;

export function contrast(palette: Palette, ink: string, paper: string) {
  const get = (key: string) => palette.find((entry) => entry.token === key)?.value?.brightness;
  const fg = get(ink);
  const bg = get(paper);
  if (fg === undefined || bg === undefined) return "算出できません";
  return ((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)).toFixed(2) + "対1";
}
