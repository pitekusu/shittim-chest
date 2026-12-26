// この本だけで使う架空の議題。参加者の画像や議事録を取りに行かない。
export const speakers = [
  {
    name: "アロナ",
    slot: "participant-a",
    color: "cyan",
    initial: "図鑑を選ぶ",
    final: "草花の図鑑",
    vote: "プラナ",
    reason: "短い時間で読めるから。",
  },
  {
    name: "プラナ",
    slot: "participant-b",
    color: "pink",
    initial: "物語を読む",
    final: "短編集",
    vote: "アロナ",
    reason: "校庭で使えるから。",
  },
  {
    name: "安倍晋三AI",
    slot: "participant-c",
    color: "lavender",
    initial: "地元の歴史を知る",
    final: "郷土史",
    vote: "アロナ",
    reason: "授業にも役立つから。",
  },
] as const;

export const records = [
  { title: "図書室に新しく置く本を一冊選ぶなら？", winner: speakers[0], date: "9月30日" },
  { title: "雨の日の昼休みは何をして過ごそうか", winner: speakers[1], date: "9月29日" },
  { title: "学園祭のポスターに使う写真を選びたい", winner: speakers[2], date: "9月28日" },
];

export const options = speakers.map(({ name, color }) => ({
  label: name,
  value: color,
  avatar: { kind: "placeholder" as const, alt: "", fallbackVariant: color },
}));
