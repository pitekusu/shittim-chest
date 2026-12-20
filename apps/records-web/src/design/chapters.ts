// 並べ替えてもフラグメントは変えない。目次では探すときの短い語を使う。
export const chapters = [
  { id: "philosophy", label: "本にしたわけ", title: "なんで本にしたのか" },
  { id: "evolution", label: "デザインの変遷", title: "AIあるあるデザインを脱臭したい" },
  { id: "brand", label: "ロゴと蔵書印", title: "アカシアの木の下にいる3人" },
  { id: "colors", label: "色の使い分け", title: "紙は真っ白にしなかった" },
  { id: "materials", label: "布と紙としおり", title: "紺の布はどう作ったか" },
  { id: "typography", label: "書体と組版", title: "「議事録」を縦に書いてみる" },
  { id: "layout", label: "余白と段組み", title: "3人の意見をどう並べる？" },
  { id: "icons", label: "アイコン", title: "この絵だけで行き先がわかる？" },
  { id: "components", label: "操作の見本", title: "議事録を一件探してみよう" },
  { id: "motion", label: "本を開く動き", title: "紙がめくれるところをスローで" },
  { id: "accessibility", label: "アクセシビリティ", title: "マウスなしでしおりを挟む" },
  { id: "platforms", label: "3つの媒体", title: "同じ一票をどこで見る？" },
  { id: "colophon", label: "奥付", title: "この本に使ったもの" },
] as const;
export type ChapterId = (typeof chapters)[number]["id"];
export const numberOf = (index: number) => String(index + 1).padStart(2, "0");
