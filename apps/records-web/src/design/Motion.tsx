import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { BookIndex } from "../components/Brand";
import { PageTurn } from "../components/RecordLoading";
import book from "../styles/book.module.css";
import transition from "../styles/brandTransition.module.css";
import guide from "./guide.module.css";
import styles from "./playground.module.css";

const staticQuery =
  "(prefers-reduced-motion: reduce), (prefers-contrast: more), (prefers-reduced-transparency: reduce), (forced-colors: active)";

function TurnStudy({ reduce }: { readonly reduce: boolean }) {
  const [rate, setRate] = useState(0);
  const paper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    for (const turn of paper.current?.getAnimations({ subtree: true }) ?? []) {
      if (!rate || reduce) {
        turn.pause();
        turn.currentTime = 0;
      } else {
        turn.updatePlaybackRate(rate);
        turn.play();
      }
    }
  }, [rate, reduce]);
  return (
    <div className={styles.turnStudy}>
      <div ref={paper}>
        <PageTurn />
      </div>
      <span>記録を開いています</span>
      <fieldset className={guide.controls} aria-label="ページを繰る速さ">
        {(
          [
            ["再生", 1],
            ["ゆっくり再生", 0.25],
            ["停止", 0],
          ] as const
        ).map(([label, value]) => (
          <button
            type="button"
            className={guide.button}
            key={label}
            disabled={reduce}
            aria-pressed={(reduce ? 0 : rate) === value}
            onClick={() => setRate(value)}
          >
            {label}
          </button>
        ))}
      </fieldset>
    </div>
  );
}

export function Motion() {
  const [forced, setForced] = useState(() => window.matchMedia(staticQuery).matches);
  const [still, setStill] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [play, setPlay] = useState({ count: 0, action: "login" });
  const sheet = useRef<HTMLDivElement>(null);
  const reduce = forced || still;
  useEffect(() => {
    const media = window.matchMedia(staticQuery);
    const changed = () => {
      setForced(media.matches);
      setPlay({ count: 0, action: "login" });
    };
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);

  useLayoutEffect(() => {
    if (reduce || play.count === 0 || !sheet.current) return;
    // 実際の紙の順序と間隔は共通CSSで決まる。見本では退室の挨拶を待つ時間だけ飛ばす。
    const turns = sheet.current.getAnimations({ subtree: true });
    const start = Math.min(...turns.map((a) => a.effect?.getTiming().delay ?? 0));
    for (const animation of turns) {
      animation.currentTime = start;
      animation.playbackRate = speed;
    }
  }, [play, reduce, speed]);

  return (
    <>
      <p>
        ログインすると議事録が開きます。一番上の布表紙はまっすぐ。次の紙は少し斜めに。端の3色を目で追うと紙が一枚ずつずれていくのがわかります。
      </p>
      <figure className={guide.block}>
        <div
          className={`${book.binding} ${book.volume} ${transition.transition} ${styles.stage}`}
          data-session={play.action}
          data-idle={play.count === 0 || undefined}
          data-still={reduce || undefined}
          aria-hidden="true"
        >
          <div className={styles.message}>議事録</div>
          <div key={play.count} ref={sheet} className={`${book.spread} ${transition.spread}`}>
            <span className={transition.paper}>
              <span />
            </span>
            <BookIndex className={`${book.leaves} ${transition.pages}`} />
          </div>
        </div>
        <div className={styles.transport}>
          <div className={guide.controls}>
            <button
              type="button"
              className={guide.button}
              onClick={() => setPlay({ count: play.count + 1, action: "login" })}
            >
              開く
            </button>
            <button
              type="button"
              className={guide.button}
              onClick={() => setPlay({ count: play.count + 1, action: "logout" })}
            >
              閉じる
            </button>
          </div>
          <fieldset className={guide.controls} aria-label="再生速度">
            {[1, 0.25].map((rate) => (
              <button
                key={rate}
                type="button"
                className={guide.button}
                disabled={reduce}
                aria-pressed={!reduce && speed === rate}
                onClick={() => {
                  setSpeed(rate);
                  setPlay({ ...play, count: play.count + 1 });
                }}
              >
                {rate}倍速
              </button>
            ))}
            <button
              type="button"
              className={guide.button}
              aria-pressed={reduce}
              disabled={forced}
              onClick={() => {
                setStill(!still);
                setPlay({ count: 0, action: "login" });
              }}
            >
              動きを減らす
            </button>
          </fieldset>
        </div>
        <output className={styles.result}>
          {play.count
            ? (play.action === "login" ? "開く見本" : "閉じる見本") +
              (reduce ? "（静止）" : "　" + speed + "倍速")
            : "ボタンで何度でも試せます。"}
          {forced && "端末の表示設定に合わせて動きを止めています。"}
        </output>
        <figcaption>
          図
          12　本物の開閉から紙の動きだけを取り出しました。横幅が狭いときは上下に開きます。実際の入退室では紙の向こうに静止した蔵書印と挨拶が現れます。
        </figcaption>
      </figure>
      <h3 className={guide.block}>記録を開くとき</h3>
      <p>
        読み込みが0.24秒を超えると、三色の索引がついた議事録が現れます。右下の角が浮き、紙が反りながら左のページに重なります。1枚につき0.9秒、4枚で静止します。記録が届けば途中でも本文に切り替わります。ここでは同じ動きを繰り返し再生できます。
      </p>
      <TurnStudy reduce={reduce} />
      <details>
        <summary>何秒ずつずらしている？</summary>
        <ul className={guide.ruleList}>
          <li>
            <strong>紙をめくる</strong>
            表紙は0.76秒。次の紙は0.084秒遅れて動き始めます。向かいの紙は0.128秒後から0.712秒かけて開きます。表紙の加速は{" "}
            <code>cubic-bezier(0.47, 0, 0.52, 0.72)</code> です。
          </li>
          <li>
            <strong>画面を切り替える</strong>
            議事録の中の移動は0.26秒。ボタンを押す動きは0.12秒です。どちらも最初に大きく動いてゆっくり止まります。
            <code>cubic-bezier(0.23, 1, 0.32, 1)</code>
          </li>
          <li>
            <strong>動きを減らす</strong>
            入退室は挨拶を含めて約4秒です。端末で動きを減らす設定にすると紙をめくらず約0.1秒で次へ進みます。見本には待ち時間を入れていません。
          </li>
        </ul>
      </details>
    </>
  );
}
