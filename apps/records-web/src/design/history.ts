import october from "../assets/design/october.webp";
import november from "../assets/design/november.webp";
import august from "../assets/design/august.webp";
import desktopNow from "../assets/design/december-desktop.webp";
import detailNow from "../assets/design/december-detail.webp";
import phoneNow from "../assets/design/december-phone.webp";
import loginNow from "../assets/design/login-after.webp";
import loginOld from "../assets/design/login-before.webp";
import desktopOld from "../assets/design/october-desktop.webp";
import detailOld from "../assets/design/october-detail.webp";
import phoneOld from "../assets/design/october-phone.webp";
import transitional from "../assets/design/transitional.webp";

// 撮影した版に対する実測値。現行トークンに置き換えない。条件・出典は議事録設計の「デザインシステムの公開資料」。
type View = { readonly src: string; readonly alt: string };
export type Comparison = {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly oldDate: string;
  readonly before: View;
  readonly after: View;
  readonly heading: string;
  readonly note: string;
  readonly metrics: readonly (readonly [string, string, string])[];
};

export const comparisons: readonly Comparison[] = [
  {
    name: "ログイン",
    width: 1280,
    height: 720,
    oldDate: "12月18日",
    before: {
      src: loginOld,
      alt: "光る菱形の軌道と半透明のパネル。英字の下に日本語の説明と水色のログインボタンが並ぶ。",
    },
    after: {
      src: loginNow,
      alt: "左の紺布に縦書きの題名とアカシアの印。右の墨色の紙に象牙色のログインボタンがある。",
    },
    heading: "光る菱形はどこへ行った？",
    note: "前の画面は端末が起動したようでちょっと格好いい。英字のロゴもサービスの説明もログイン方法も右の小さな枠に詰めていました。今は左の表紙に日本語で題名を書いています。右の紙に大きく残したのは「Discordでログイン」です。",
    metrics: [],
  },
  {
    name: "一覧",
    width: 1440,
    height: 900,
    oldDate: "10月7日",
    before: { src: desktopOld, alt: "水色の地に白いカードが3列。先頭の議題は2行に折り返す。" },
    after: {
      src: desktopNow,
      alt: "生成りの地に2列。先頭の議題は1行になり依頼者と勝者が横に並ぶ。",
    },
    heading: "3列のほうがたくさん見える",
    note: "一度に題名が6件も読めたのは旧版のいいところです。2列にすると4件。代わりに「図書室に新しく置く本を一冊選ぶなら？」が一行に収まります。角丸のカードも右下の幾何学模様も今なお現役です。",
    metrics: [
      ["題名が全部見える件数", "6件", "4件"],
      ["全体が見えるカード", "3件", "2件"],
      ["カードの幅", "336px", "548px"],
      ["列の間隔", "20px", "24px"],
      ["題名の幅", "286px", "490px"],
      ["文字サイズ", "19.2px", "24.48px"],
      ["太さ", "700", "700"],
      ["行の高さ", "31.68px", "39.17px"],
      ["文字と背景", "12.98対1", "12.34対1"],
    ],
  },
  {
    name: "スマホの一覧",
    width: 390,
    height: 844,
    oldDate: "10月7日",
    before: { src: phoneOld, alt: "並び順は英字のNEWとOLD。下の2段のメニューが手前に重なる。" },
    after: {
      src: phoneNow,
      alt: "並び順は新しい順と古い順。上にアカウントの入口があり下の5項目には絵と文字が並ぶ。",
    },
    heading: "スマホの下の段が空いた",
    note: "以前は画面の下に移動も設定もログアウトも詰めていました。今はよく行く5か所を絵と名前で一列に並べています。上にメニューと検索結果の件数が加わった分だけ最初の議題が下がりました。上の帯には昔の菱形と英字が残っています。",
    metrics: [
      ["題名が全部見える件数", "1件", "1件"],
      ["カードの幅", "358px", "358px"],
      ["先頭のカードまでの距離", "499px", "624px"],
      ["題名の幅", "308px", "312px"],
      ["文字サイズ", "19.2px", "20px"],
      ["太さ", "700", "700"],
      ["行の高さ", "31.68px", "32px"],
      ["文字と背景", "12.98対1", "12.28対1"],
    ],
  },
  {
    name: "議論の中身",
    width: 1440,
    height: 900,
    oldDate: "10月7日",
    before: {
      src: detailOld,
      alt: "議題が幅いっぱいの大見出し。下に3人の初回意見と最終案が見える。",
    },
    after: {
      src: detailNow,
      alt: "議題の右に勝者と得票数。意見の上には投票や最終決定まで飛べる目次がある。",
    },
    heading: "結局どの案に決まったの？",
    note: "以前は上から読むと3人の案が先に目に入ります。結果だけ知りたい日もあるので今は右上に勝者と票数を載せています。議題は少し小さくして長いものも最後まで折り返します。その分この画面では最終案の続きが下に隠れます。",
    metrics: [
      ["題名の幅", "1000px", "832px"],
      ["文字サイズ", "36.8px", "27.2px"],
      ["太さ", "700", "700"],
      ["行の高さ", "46px", "40.8px"],
      ["文字と背景", "12.37対1", "12.69対1"],
    ],
  },
];

export const timeline = [
  {
    date: "8月23日",
    title: "電子端末の頃",
    src: august,
    height: 720,
    width: 1280,
    alt: "円軌道の隣に英字の認証ボタンがある旧ログイン画面",
    text: "青緑の光と青紫の影で奥行きを出していました。暗い画面が加わったのもこの頃です。ボタンの英字にまで使った書体のDelogyは今も表紙に残っています。",
  },
  {
    date: "10月8日",
    title: "一覧を2列に",
    src: october,
    height: 723,
    width: 1280,
    alt: "2列のうち左に検索結果が1件。右半分は空白。",
    text: "カードが横に広がって依頼者と勝者が横並びになりました。記録を開いて戻るときに絞り込み条件や元の位置を覚える仕組みもこのときに入りました。",
  },
  {
    date: "11月29日",
    title: "長い議題も最後まで",
    src: november,
    height: 2278,
    width: 1280,
    alt: "2行に折り返した議題の右に勝者欄がある",
    text: "議題が長いと見出しだけで何行も使ってしまいます。本文の幅に応じて字の大きさを変えました。今も議題の幅は全角でおよそ38字までです。",
  },
  {
    date: "12月13日",
    title: "左端に背表紙がついた",
    src: transitional,
    height: 723,
    width: 1280,
    alt: "画面の左端に細い紺の帯と白い縦組みの題字。一覧の背景には格子と光の輪が見える。",
    text: "淡い格子と光の輪を残したまま左端に紺の帯が登場します。縦書きの「シッテムの箱」はこの細さにぴったり。今のログイン画面でも縦に読めます。",
  },
  {
    date: "12月19日〜20日",
    title: "木陰の3人が表紙に登場",
    src: loginNow,
    height: 720,
    width: 1280,
    alt: "見開きになった12月20日のログイン画面",
    text: "表紙にアカシアの蔵書印が入りました。左の目次も同じ紺布でくるみました。明るいときは生成りの紙。暗くすると墨色に替わっても題字とボタンの場所は動きません。",
  },
] as const;
