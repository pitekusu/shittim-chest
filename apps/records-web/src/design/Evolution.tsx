import { Tabs } from "@base-ui/react/tabs";
import { useState } from "react";

import { Photograph } from "./Photograph";
import { comparisons, timeline, type Comparison } from "./history";
import styles from "./evolution.module.css";
import guide from "./guide.module.css";

const modes = ["並べる", "重ねる", "旧版", "現行版"] as const;

function Spread({ item }: { readonly item: Comparison }) {
  const [mode, setMode] = useState<(typeof modes)[number]>("並べる");
  const [boundary, setBoundary] = useState(50);
  const { before, after, width, height, oldDate, name, metrics } = item;

  return (
    <>
      <figure className={styles.spread} data-phone={width < height}>
        <div className={styles.bar}>
          <fieldset className={styles.modes} aria-label="比べ方">
            {modes.map((label) => (
              <button
                type="button"
                key={label}
                aria-pressed={label === mode}
                onClick={() => setMode(label)}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <span>
            {width} × {height}px
          </span>
        </div>
        {mode === "重ねる" ? (
          <div className={styles.overlay}>
            <div className={styles.layers}>
              <img src={after.src} alt={after.alt} width={width} height={height} decoding="async" />
              <img
                src={before.src}
                alt={before.alt}
                style={{ clipPath: `inset(0 ${100 - boundary}% 0 0)` }}
                width={width}
                height={height}
                decoding="async"
              />
              <span className={styles.divider} style={{ left: boundary + "%" }} />
            </div>
            <input
              type="range"
              aria-label="旧版を見せる割合"
              aria-valuetext={`左が旧版 ${boundary}%、右が現行版 ${100 - boundary}%`}
              min="0"
              max="100"
              value={boundary}
              onChange={(e) => setBoundary(e.currentTarget.valueAsNumber)}
            />
            <div className={styles.ends}>
              <span>左　{oldDate}</span>
              <span>右　12月20日</span>
            </div>
          </div>
        ) : (
          <div className={styles.pictures} data-pair={mode === "並べる"}>
            {mode !== "現行版" && (
              <Photograph {...before} title={name + "　" + oldDate} width={width} height={height} />
            )}
            {mode !== "旧版" && (
              <Photograph {...after} title={name + "　12月20日"} width={width} height={height} />
            )}
          </div>
        )}
        <figcaption>
          図 02　2026年の{name}。
          {metrics.length
            ? "同じ架空の議題をライトモードで表示。"
            : "ダークモードで撮影した当時の画面。公開資料へのリンクはまだありません。"}
        </figcaption>
      </figure>
      <div className={styles.notes}>
        <div>
          <h3>{item.heading}</h3>
          <p>{item.note}</p>
        </div>
        {metrics.length > 0 && (
          <table>
            <caption>画面で測った値</caption>
            <thead>
              <tr>
                <th scope="col">項目</th>
                <th scope="col">{oldDate}</th>
                <th scope="col">12月20日</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map(([label, beforeValue, afterValue]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{beforeValue}</td>
                  <td>{afterValue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

export function Evolution() {
  return (
    <>
      <p>
        AIに画面を作ってもらうとなぜか青い輪っかが光りがちです。ボタンの後ろはすりガラスで何でも角を丸くする。うちのログイン画面も見事に全部入りでした。
      </p>
      <p>じゃあ本の表紙を付けたらどうなるか。ログイン画面から見比べてみてください。</p>
      <Tabs.Root className={guide.block} defaultValue={comparisons[0].name}>
        <Tabs.List className={styles.tabs} aria-label="比べる画面" activateOnFocus>
          {comparisons.map(({ name }) => (
            <Tabs.Tab key={name} value={name}>
              {name}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {comparisons.map((item) => (
          <Tabs.Panel key={item.name} value={item.name}>
            <Spread item={item} />
          </Tabs.Panel>
        ))}
      </Tabs.Root>
      <details>
        <summary>どの画面をどう測ったか</summary>
        <p>
          一覧と詳細は10月7日と12月20日のプログラムで開きました。架空の記録12件を同じ順で入れています。先頭は「図書室に新しく置く本を一冊選ぶなら？」です。ログインはそれぞれの版で保存してあった画像です。
        </p>
        <p>
          Chromium 160を日本語で使い、表示倍率は100％。1
          CSSピクセルが画像の1ピクセルです。ページの先頭で固定メニューに隠れていない題名とカードを数えました。文字の値は先頭の議題から取りました。幅は題名の欄の内幅です。
        </p>
        <p>
          文字と背景の比は文字を隠して背景だけを撮り、題名の範囲で文字色との明るさの差が一番小さい点を使いました。探すのにかかる時間や読みやすさの感じ方は測っていません。
        </p>
      </details>
      <div className={guide.block}>
        <h3>2026年のアルバム</h3>
        <ol className={styles.timeline}>
          {timeline.map(({ date, title, text, ...image }) => (
            <li key={date}>
              <div className={styles.date}>{date}</div>
              <Photograph {...image} title={title} />
              <p>{text}</p>
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}
