import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ArchiveSeal } from "../components/Brand";
import book from "../styles/book.module.css";
import type { Theme } from "../theme";
import styles from "./colors.module.css";
import guide from "./guide.module.css";
import { contrast, readPalette, type Palette } from "./palette";

const themes = [
  ["light", "ライト"],
  ["dark", "ダーク"],
] as const;

function InkSample({ theme, palette }: { readonly theme: Theme; readonly palette: Palette }) {
  return (
    <div
      data-records-palette={theme}
      className={theme === "dark" ? `${styles.sample} ${book.volume}` : styles.sample}
    >
      <div className={styles.cover}>
        <ArchiveSeal className={styles.imprint} />
        <span>議事録</span>
      </div>
      <div className={styles.paper}>
        <small>9月30日　図書委員</small>
        <strong>図書室に新しく置く本を一冊選ぶなら？</strong>
        <Link to="#components">記録の見本へ →</Link>
      </div>
      <dl className={styles.ratios}>
        <div>
          <dt>記録の本文と紙</dt>
          <dd>{contrast(palette, "ink-900", "reading-surface")}</dd>
        </div>
        <div>
          <dt>注釈と紙</dt>
          <dd>{contrast(palette, "ink-600", "reading-surface")}</dd>
        </div>
        <div>
          <dt>リンクと紙</dt>
          <dd>{contrast(palette, "link", "reading-surface")}</dd>
        </div>
        <div>
          <dt>集計の本文と紙</dt>
          <dd>{contrast(palette, "sheet-ink", "sheet-paper")}</dd>
        </div>
        <div>
          <dt>集計の日時と紙</dt>
          <dd>{contrast(palette, "sheet-muted", "sheet-paper")}</dd>
        </div>
        <div>
          <dt>首位の金色と紙</dt>
          <dd>{contrast(palette, "sheet-gold", "sheet-paper")}</dd>
        </div>
        <div>
          <dt>この本の本文と紙</dt>
          <dd>{contrast(palette, "text", "volume")}</dd>
        </div>
      </dl>
    </div>
  );
}

function Swatch({ label, code }: { readonly label: string; readonly code?: string }) {
  const [result, setResult] = useState("");
  const value = useRef<HTMLElement>(null);
  async function copy() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setResult("コピーしました");
    } catch {
      window.getSelection()?.selectAllChildren(value.current!);
      setResult("選択した文字をコピーしてください");
    }
  }
  return (
    <div className={styles.swatch}>
      <button
        type="button"
        onClick={copy}
        disabled={!code}
        aria-label={label + " " + (code ?? "取得不可") + "をコピー"}
        onBlur={() => setResult("")}
      >
        <span aria-hidden="true" style={{ backgroundColor: code }} />
        <code ref={value}>{code ?? "取得不可"}</code>
      </button>
      <output>{result}</output>
    </div>
  );
}

export function Colors() {
  const [format, setFormat] = useState<"hex" | "rgb">("hex");
  const [samples, setSamples] = useState<Record<Theme, Palette> | null>(null);
  const refs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const update = () => {
      const get = (theme: Theme) => {
        const root = refs.current!.querySelector<HTMLElement>(`[data-records-palette="${theme}"]`)!;
        return readPalette(root, root.firstElementChild as HTMLElement);
      };
      setSamples({ light: get("light"), dark: get("dark") });
    };
    const media = window.matchMedia(
      "(prefers-reduced-transparency: reduce), (prefers-contrast: more)",
    );
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return (
    <>
      <p>
        議題を読むところには少し黄みのある生成りを敷きます。本文は濃い紺。日付の青は一段薄くして先に議題を拾えるようにしています。
      </p>
      <p>
        ダークモードでは、議題を探す目録から最後の一文まで、墨色の紙が続きます。見出しは少し明るい象牙色、日付は落ち着いた灰色です。「いろいろな記録」では同じ紙に、首位の数字と王冠を金色で示します。
      </p>
      <div hidden ref={refs} aria-hidden="true">
        {themes.map(([theme]) => (
          <div
            key={theme}
            data-records-palette={theme}
            className={theme === "dark" ? book.volume : undefined}
          >
            <span className={theme === "dark" ? book.volume : undefined} />
          </div>
        ))}
      </div>
      {samples && (
        <>
          <figure className={guide.block}>
            <div className={guide.split}>
              {themes.map(([theme, name]) => (
                <div key={theme}>
                  <h3>{name}</h3>
                  <InkSample theme={theme} palette={samples[theme]} />
                </div>
              ))}
            </div>
            <figcaption>
              図
              04　同じ議題で比べた配色の見本。比の数字が大きいほど紙と文字の明るさに差があります。本文と小さな注釈はどちらも4.5対1以上が目安です。
            </figcaption>
          </figure>
          <div className={guide.block}>
            <div className={styles.heading}>
              <h3>色見本</h3>
              <fieldset className={guide.controls} aria-label="色の表し方">
                {(["hex", "rgb"] as const).map((name) => (
                  <button
                    type="button"
                    key={name}
                    className={guide.button}
                    aria-pressed={format === name}
                    onClick={() => setFormat(name)}
                  >
                    {name.toUpperCase()}
                  </button>
                ))}
              </fieldset>
            </div>
            <p>色か数字を押すとコードをコピーできます。布は織り目をのせる前の色です。</p>
            <div className={styles.swatches}>
              <div className={styles.columns}>
                <span>使うところ</span>
                <span>ライト</span>
                <span>ダーク</span>
              </div>
              {samples.light.map(({ token, label }, i) => (
                <div key={token} className={styles.row}>
                  <strong>{label}</strong>
                  {themes.map(([theme, name]) => {
                    const code = samples[theme][i].value?.[format];
                    return (
                      <Swatch key={theme + format + code} label={name + "の" + label} code={code} />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <details>
            <summary>色と文字の組み合わせを調べる</summary>
            <p>
              このページを開いたブラウザーでWeb版の配色を読み取っています。赤と緑と青の値からそれぞれの明るさを求めて文字と下地の比を計算しています。強制カラーでは画面に出る色が設定値と異なります。
            </p>
            <p>
              アロナのシアンをそのまま明るい紙に置いたときの比は
              {contrast(samples.light, "persona-cyan", "reading-surface")}
              です。小さな文字は読みづらいので話し手の名前は本文と同じ色で書きます。
            </p>
          </details>
        </>
      )}
    </>
  );
}

export function Materials() {
  const [scale, setScale] = useState(1);
  return (
    <>
      <p>
        表紙に近づくと縦糸と横糸が見えます。明るい紺は小さな織り目を規則正しく繰り返すだけ。暗い紺では糸の長さや隙間もばらばらです。
      </p>
      <figure className={guide.block}>
        <fieldset className={guide.controls} aria-label="布目の拡大率">
          {[1, 4, 12].map((factor) => (
            <button
              className={guide.button}
              type="button"
              key={factor}
              aria-pressed={scale === factor}
              onClick={() => setScale(factor)}
            >
              {factor === 1 ? "等倍" : factor + "倍"}
            </button>
          ))}
        </fieldset>
        <div className={styles.clothSamples}>
          {themes.map(([theme, name]) => (
            <div key={theme}>
              <div className={styles.weave} data-records-palette={theme} aria-hidden="true">
                <div style={{ transform: "scale(" + scale + ")" }} />
              </div>
              <strong>{name}</strong>　{theme === "light" ? "5 × 6" : "126 × 114"}px
            </div>
          ))}
        </div>
        <figcaption>
          図
          05　表紙と同じ布を拡大。数字は繰り返し一枚分の大きさです。コントラストを強めたり透明度を下げたりしたときは織り目を省きます。
        </figcaption>
      </figure>
      <div className={guide.split}>
        <figure>
          <div className={styles.seam} aria-hidden="true">
            <div>
              <span>綴じ目</span>
              <strong>議論の記録</strong>
              <span>いろいろな記録</span>
            </div>
            <div>
              <span>紙面</span>
              <i />
              <i />
              <i />
            </div>
          </div>
          <figcaption>図 06　背と布の境に光が一本。右端の影は紙に落ちます。</figcaption>
        </figure>
        <div>
          <h3>今どこまで読んだっけ</h3>
          <p>
            目次で一か所だけ飛び出しているのが象牙色のしおりです。読んでいる章を太字でも示します。このページでも先へ読み進めるとしおりが移ります。
          </p>
          <p>
            紙の上で段落を区切るときは細い罫線を引きます。紙と布が重なるところにだけ影があると一枚の表紙に見えます。
          </p>
        </div>
      </div>
    </>
  );
}
