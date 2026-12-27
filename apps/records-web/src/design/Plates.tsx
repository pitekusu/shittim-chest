import { useLayoutEffect, useRef, useState } from "react";

import voting from "../assets/design/voting.webp";
import votingDark from "../assets/design/voting-dark.webp";
import type { Theme } from "../theme";
import ivoryMark from "../assets/shittim-s/ivory.svg?no-inline";
import navyMark from "../assets/shittim-s/navy.svg?no-inline";
import ivorySeal from "../assets/shittim-s/seal-ivory.svg?no-inline";
import navySeal from "../assets/shittim-s/seal-navy.svg?no-inline";
import { OpinionRelay } from "../components/OpinionRelay";
import { speakerName } from "../lib/memorialParticipants";
import { ArchiveSeal, BookSignature } from "../components/Brand";
import { destinations, NavigationIcon } from "../components/Layout";
import detail from "../styles/detail.module.css";
import { systemInfo } from "../systemInfo";
import { Photograph } from "./Photograph";
import { records, speakers } from "./examples";
import guide from "./guide.module.css";
import styles from "./plates.module.css";

const source = systemInfo.repositoryUrl + "/blob/" + (systemInfo.sourceSha || "main") + "/";

const signatureSurfaces = [
  { surface: "cloth", caption: "紺の布に白藍" },
  { surface: "paper", caption: "生成りの紙に濃紺" },
];

const roundMarks = [
  { id: "navy", name: "紺地に水色の箔", original: navyMark, small: navySeal },
  { id: "ivory", name: "生成りに濃紺", original: ivoryMark, small: ivorySeal },
];

export function Brand() {
  const [clearance, setClearance] = useState(false);
  return (
    <>
      <p>
        「シッテム」はアカシア材の呼び名の一つです。議事録の蔵書印には、枝を見上げる3人を描きました。木の根元から3人の足元まで、草の生えた地面がひと続きになっています。
      </p>
      <figure className={guide.block}>
        <div className={styles.drawing} data-guides={clearance}>
          <div className={styles.stamp}>
            <ArchiveSeal className={styles.print} />
            <div className={styles.measure} aria-hidden="true">
              <span>66</span>
              <span>47</span>
            </div>
          </div>
          <div className={styles.legend}>
            <svg viewBox="0 0 300 50" aria-hidden="true">
              <path d="M132 0V8L50 37V50M170 0V8L150 37V50M208 0V8L250 37V50" />
            </svg>
            <div>
              <strong>アロナ</strong>
              <strong>安倍晋三</strong>
              <strong>プラナ</strong>
            </div>
          </div>
        </div>
        <div className={styles.figureEnd}>
          <figcaption>図 03　中央で右上の枝を指しているのは安倍晋三です。</figcaption>
          <button
            type="button"
            className={guide.button}
            aria-pressed={clearance}
            onClick={() => setClearance(!clearance)}
          >
            余白と比率
          </button>
        </div>
      </figure>
      <div className={guide.split}>
        {signatureSurfaces.map(({ surface, caption }) => (
          <figure key={surface}>
            <div className={styles.signatures} data-surface={surface}>
              <BookSignature />
              <div>
                シッテムの箱 <span>議事録</span>
              </div>
            </div>
            <figcaption>{caption}</figcaption>
          </figure>
        ))}
      </div>
      <h3 className={guide.block}>英字の最後になぜArchive？</h3>
      <p>
        これまでの議論を保存し、後から読み返せるようにするためです。印の隣に英字を二段で添え、下段の「ARCHIVE」は印と同じ色にします。和文の題名がすぐ近くにあれば印だけでも使います。
      </p>
      <details>
        <summary>どこまで小さくできる？</summary>
        <div className={styles.scale}>
          {[54, 96, 216].map((width) => (
            <div key={width}>
              <ArchiveSeal className={styles.print} />
              <span>{width}px</span>
            </div>
          ))}
        </div>
        <p>
          印の幅が54pxだと見分けられるのは樹形と人の並びぐらいです。ふだんは84〜112pxが目安。髪や指先まで見せたいときは216px以上を使います。幅が54pxを切るときは名前だけを残します。
        </p>
        <p>
          縦横の比率は横66に対して縦47です。外側には幅の約6分の1の余白を取ります。明るい紙には濃紺、紺布や暗い紙には白藍（しらあい）で刷ります。
        </p>
        <p>
          上段はDelogyの標準の太さで字間は0.044emです。下段は上段の86％の大きさで、字間は0.1148em。下段を0.0216em右に寄せて、SHITTIMとARCHIVEの両端を揃えます。二段の間は上段の0.32emで周りに1em空けます。
        </p>
      </details>
      <h3 className={guide.block}>封筒とアイコンの「S」</h3>
      <p>
        表紙の英字からShittimの頭文字を取り、右上に索引と同じ三色の線を添えました。メモリアルロビーの封蝋や、Web・Discord・Androidのアイコンに使います。
      </p>
      <div className={styles.roundMarks}>
        {roundMarks.map(({ id, name, original, small }) => (
          <figure key={id}>
            <img src={original} width={176} height={176} alt={name + "の円形ロゴ"} />
            <figcaption>
              <strong>{name}</strong>
              <div>
                <a
                  href={original}
                  download={"shittim-s-" + id + ".svg"}
                  aria-label={name + "の原図を保存（SVG）"}
                >
                  原図を保存
                </a>
                <a
                  href={small}
                  download={"seal-" + id + ".svg"}
                  aria-label={name + "の小型版を保存（SVG）"}
                >
                  小型版を保存
                </a>
              </div>
            </figcaption>
          </figure>
        ))}
      </div>
      <p className={guide.caption}>
        封筒には紺の蝋で「S」と円罫を浮き上がらせました。ブラウザーのタブには、三色の罫線を太くして「S」を少し大きくした生成りの小型版を使います。
      </p>
    </>
  );
}

const readingExample = speakers.map(({ slot, name, initial, final }, index) => ({
  slot,
  name: speakerName(slot, name),
  initial: {
    summary: initial,
    proposal: [
      "先生、図書室の窓から見えるあの白い花、何という名前でしょう？　表紙を開けば、校庭を探検できる本がいいです。",
      "昼休みの終わりに、続きが気になる一冊を。明日も図書室に来たくなると思います。",
      "ここに学校が建つ前は、どんな町だったのか。古い写真を今の景色と並べてみましょう。",
    ][index],
  },
  final: {
    title: final,
    proposal: [
      "花の色から引ける図鑑なら、昼休みにも使えそうです。白い花のページを、先生と一緒に探します！",
      "一話ずつ読める短い物語を選びます。残りの時間でアロナ先輩と、校庭にも行けますね。",
      "昔の通学路の地図が入った本を選びました。どの道が今も残っているか、足を運んで確かめたいですね。",
    ][index],
  },
}));

export function LayoutExample() {
  const [narrow, setNarrow] = useState(false);
  const [dimensions, setDimensions] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // 段組みの切替条件は議論詳細のCSSに任せ、実際に確保できた幅と列数を示す。
    const observer = new ResizeObserver(([entry]) => {
      const { gridTemplateColumns, columnGap } = getComputedStyle(entry.target);
      const count = gridTemplateColumns.split(" ").length;
      const gap = count > 1 ? "　間隔" + Math.round(parseFloat(columnGap)) + "px" : "";
      setDimensions(Math.round(entry.contentRect.width) + "px　" + count + "列" + gap);
    });
    observer.observe(grid.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <p>
        図書室に置く本を一冊選びます。一人ずつ、初回意見から最終案まで読んでみましょう。スクロールに合わせて、顔と名前、目次の印が切り替わります。
      </p>
      <figure className={guide.block}>
        <fieldset
          className={`${guide.controls} ${styles.widthControls}`}
          aria-label="意見を並べる幅"
        >
          <button
            type="button"
            className={guide.button}
            aria-pressed={!narrow}
            onClick={() => setNarrow(false)}
          >
            紙幅いっぱい
          </button>
          <button
            type="button"
            className={guide.button}
            aria-pressed={narrow}
            onClick={() => setNarrow(true)}
          >
            スマホ幅
          </button>
        </fieldset>
        <div className={styles.opinions} data-narrow={narrow}>
          <div className={detail.recordDocument}>
            <div className={styles.dimension}>{dimensions}</div>
            <OpinionRelay ref={grid} speakers={readingExample} />
          </div>
        </div>
        <figcaption>
          図 08　{records[0].title}
          　幅に余裕があるときは左に話者、中央に発言、右に目次を置きます。スマホでは話者が本文の上に残ります。
        </figcaption>
      </figure>
      <div className={guide.split}>
        <div>
          <h3>何と何を離すか</h3>
          <p>
            補足はすぐそばに8px。欄どうしなら16px。話が変わるところはもっと広く空けます。見開きの左右を一緒に置けないときは表紙を上に移して本文の幅を確保します。
          </p>
        </div>
        <figure>
          <div className={styles.ruler} aria-label="余白の寸法">
            {[1, 2, 3, 4, 6, 8].map((step) => (
              <div key={step}>
                <span>{4 * step}px</span>
                <i style={{ width: `var(--records-space-${step})` }} />
                <span>{step === 2 ? "注釈" : step === 4 ? "欄の間" : ""}</span>
              </div>
            ))}
          </div>
          <figcaption>図 09　濃い部分が実寸です。4pxがひと目盛り。</figcaption>
        </figure>
      </div>
      <details>
        <summary>議事録の段組みと余白</summary>
        <p>
          目録は日付ごとにまとめ、議題の右に依頼者と勝者を置きます。幅が足りないときは議題の下に二人の名前が移ります。発言の幅は約40字まで。紙幅が64rem未満なら目次を上へ、54rem未満なら顔と名前も上へ移します。列の間は紙幅の4%を目安に28〜70px空けます。
        </p>
        <p>
          目録で行をたどると、日付に添えた空がその議論の時刻に変わります。勝者の署名には、アロナはクジラ、プラナは青い折鶴、安倍晋三は角印を添えます。親愛度の欄では、この印と点数の増減を消印にして、3人の切手に押します。最終決定の便箋では、二人のシールは端から貼り付き、角印は朱色の跡を残します。
        </p>
      </details>
    </>
  );
}

export function Icons() {
  const [show, setShow] = useState(true);
  return (
    <>
      <p>
        吹き出しなら会話を想像できます。でも本が重なった絵はどうでしょう。スマホの下に並ぶ5つの絵には短い名前も付けました。
      </p>
      <figure className={guide.block}>
        <div className={styles.navigation} data-labels={show}>
          {destinations.map(({ icon, short }) => (
            <span key={icon}>
              <NavigationIcon kind={icon} />
              <span>{short}</span>
            </span>
          ))}
        </div>
        <div className={styles.figureEnd}>
          <figcaption>図 10　議事録の下にある5つの行き先。名前を隠して見比べられます。</figcaption>
          <button type="button" className={guide.button} onClick={() => setShow(!show)}>
            {show ? "名前を隠す" : "名前を表示"}
          </button>
        </div>
      </figure>
      <div className={guide.split}>
        <figure>
          <div className={styles.gridIcon} aria-hidden="true">
            <NavigationIcon kind="gallery" />
          </div>
          <figcaption>
            図
            11　生徒図鑑の絵を拡大。24四方の中に太さ1.65の線を引きます。角と線の端は丸くしています。
          </figcaption>
        </figure>
        <ul className={styles.index}>
          {destinations.map(({ icon, label }) => (
            <li key={icon}>
              <NavigationIcon kind={icon} />
              {label}
              <span>20px</span>
            </li>
          ))}
          <li>
            <NavigationIcon kind="about" />
            システム構成<span>17px</span>
          </li>
        </ul>
      </div>
    </>
  );
}

const voters = speakers.map((person) => ({
  ...person,
  name: speakerName(person.slot, person.name),
}));

export function Platforms({ theme }: { readonly theme: Theme }) {
  const [index, setIndex] = useState(1);
  const person = voters[index];
  const choice = voters.find((candidate) => candidate.name === person.vote)!;
  return (
    <>
      <p>
        図書室の本を選んだ3人がそれぞれ一票ずつ入れます。誰から誰への一票か。どうしてその本を選んだか。画面が違ってもこの二つは追えるようにしています。
      </p>
      <div className={guide.block}>
        <h3>Webは3通の封筒を開く</h3>
        <div className={`${guide.split} ${styles.webVotes}`}>
          <figure>
            <Photograph
              title="投票結果　Web版"
              src={theme === "dark" ? votingDark : voting}
              width={1120}
              height={746}
              alt="クジラの封筒にはアロナが「プラナちゃん」、折鶴の封筒にはプラナが「アロナ先輩」、朱印の封筒には安倍晋三が「アロナ先輩」と書いた票。"
            />
            <figcaption>図 13　3通の開票後。アロナが2票を集めて勝者に。</figcaption>
          </figure>
          <div>
            <p>
              アロナはクジラ、プラナは折鶴、安倍晋三は朱印を押した和紙で封をします。中の票には、それぞれがいつも相手を呼ぶときの名前が書かれています。
            </p>
            <fieldset className={guide.controls} aria-label="投票した人">
              <legend>投票した人を選んで理由を読む</legend>
              {voters.map(({ name }, i) => (
                <button
                  type="button"
                  key={name}
                  className={guide.button}
                  aria-pressed={index === i}
                  onClick={() => setIndex(i)}
                >
                  {name}
                </button>
              ))}
            </fieldset>
            <output className={styles.verdict}>
              <strong>
                {person.name} → {person.vote}
              </strong>
              <span>
                {choice.final}を選んだ理由は、{person.reason}
              </span>
            </output>
          </div>
        </div>
      </div>
      <div className={guide.split}>
        <div>
          <h3>Androidは名前をタップ</h3>
          <fieldset className={styles.triangle} aria-label="Androidの投票者">
            {voters.map(({ name }, i) => (
              <button
                type="button"
                key={name}
                aria-pressed={index === i}
                onClick={() => setIndex(i)}
              >
                {name}
              </button>
            ))}
          </fieldset>
          <div className={styles.bottomSheet}>
            <strong>
              {person.name} → {person.vote}
            </strong>
            <br />
            {person.reason}
          </div>
          <p>
            3人で投票したときは三角形に配置します。名前に触れると画面の下から理由の欄が出てきます。
          </p>
        </div>
        <div>
          <h3>Discordは投稿を追う</h3>
          <div className={styles.post}>
            <strong>{person.name}</strong>
            <b>投票</b>
            <b>投票先</b>
            <div>{person.vote}</div>
            <b>理由</b>
            <div>{person.reason}</div>
          </div>
          <p>
            全員の票がそろってから一人ずつ順番に投稿します。文字の大きさや色はDiscord側で変わるので見出しと引用で区切ります。
          </p>
        </div>
      </div>
      <p className={guide.caption}>
        AndroidとDiscordは情報の並び方を示した略図です。票と理由はこの本のための架空の例です。
      </p>
    </>
  );
}

export function Colophon() {
  return (
    <>
      <p>シッテムの箱の装丁　初版</p>
      <p>
        最終更新　<time dateTime="2026-12-27">2026年12月27日</time>
      </p>
      <dl className={styles.credits}>
        <div>
          <dt>和文と数字</dt>
          <dd>
            LINE Seed JP　Regular／Bold／ExtraBold
            <br />
            <a href={source + "apps/records-web/third_party/line-seed/OFL.txt"}>
              SIL Open Font License 1.1
            </a>
          </dd>
        </div>
        <div>
          <dt>手紙の本文と署名</dt>
          <dd>
            SIL Open Font License 1.1
            <div className={styles.creditLinks}>
              <a href="/assets/licenses/hachimarupop-OFL.txt">Hachi Maru Pop</a>
              <a href="/assets/licenses/newtegomin-OFL.txt">New Tegomin</a>
              <a href="/assets/licenses/yujisyuku-OFL.txt">Yuji Syuku</a>
              <a href="/assets/licenses/zhimangxing-OFL.txt">Zhi Mang Xing</a>
            </div>
          </dd>
        </div>
        <div>
          <dt>英字の題字</dt>
          <dd>
            Delogy Regular　Rasul Hasan
            <br />
            <a href="https://befonts.com/delogy-typeface.html" rel="noreferrer">
              配布元と利用条件
            </a>
            （商用利用可）
          </dd>
        </div>
        <div>
          <dt>図案と織り</dt>
          <dd>
            シッテムの箱
            <div className={styles.creditLinks}>
              <a href={source + "apps/records-web/src/assets/acacia.svg"}>蔵書印の原図</a>
              <a href={source + "apps/records-web/src/assets/bookcloth.svg"}>明るい紺布</a>
              <a href={source + "apps/records-web/src/assets/bookcloth-navy.svg"}>暗い紺布</a>
            </div>
          </dd>
        </div>
        <div>
          <dt>アイコンと図版</dt>
          <dd>
            議事録Web版の
            <a href={source + "apps/records-web/src/components/Layout.tsx"}>
              ナビゲーション用の線画
            </a>
            。掲載した画面は各時期の表示試験用の画像と復元した画面です。
          </dd>
        </div>
        <div>
          <dt>利用条件</dt>
          <dd className={styles.creditLinks}>
            <a href={source + "LICENSE-SCOPE.md"}>コードのMITライセンスと対象範囲</a>
            <a href={source + "apps/records-web/THIRD_PARTY_NOTICES.md"}>同梱素材のクレジット</a>
          </dd>
        </div>
      </dl>
      <h3>装丁の記録</h3>
      <ul className={guide.ruleList}>
        <li>
          <strong>2026年12月19日</strong>
          アカシアの印と布表紙が登場。和文と英字の組み方や3人の目印を共通の決まりにしました。
        </li>
        <li>
          <strong>2026年12月20日</strong>
          明暗それぞれの布と紙の使い方をそろえました。見本と昔の画面をまとめてこの本に収録しました。
        </li>
        <li>
          <strong>2026年12月21日</strong>
          封筒やアイコンに使う円形の「S」を、紺地と生成りの二つの配色で加えました。
        </li>
        <li>
          <strong>2026年12月25日</strong>
          アカシアの蔵書印を描き直し、白藍と濃紺の刷り上がりを並べました。
        </li>
        <li>
          <strong>2026年12月27日</strong>
          Webの投票に、3人それぞれの封と呼び名を取り入れました。3通目を開くと、勝者の印が付きます。親愛度の切手にも、封筒と同じ図柄を使いました。
        </li>
      </ul>
    </>
  );
}
