import { useLayoutEffect, useRef, useState } from "react";

import { AvatarSelect } from "../components/AvatarSelect";
import { BookSignature } from "../components/Brand";
import { PageTurn } from "../components/RecordLoading";
import book from "../styles/book.module.css";
import { ErrorPanel } from "../components/ErrorPanel";
import common from "../styles/common.module.css";
import "../styles/memorialFonts.generated.css";
import home from "../styles/home.module.css";
import { options, records } from "./examples";
import guide from "./guide.module.css";
import styles from "./playground.module.css";

const types = [
  ["title", "表題", "シッテムの箱"],
  ["section", "見出し", "3人の意見"],
  ["reading", "本文", "一冊だけ選ぶなら草花の図鑑はどうでしょう。"],
  ["control", "操作", "記録を読む"],
  ["caption", "注釈", "2026年9月30日　15時30分"],
] as const;
const sample = "シッテムの箱　議事録";
const letterHands = [
  { name: "アロナ", body: "Hachi Maru Pop", closing: "アロナより" },
  { name: "プラナ", body: "New Tegomin", closing: "プラナ" },
  { name: "安倍晋三", body: "Yuji Syuku", closing: "安倍晋三", signature: "Zhi Mang Xing" },
];

export function TypeSpecimen() {
  const [value, setValue] = useState(sample);
  const [vertical, setVertical] = useState(true);
  const [weight, setWeight] = useState(700);
  const list = useRef<HTMLDListElement>(null);
  const [specs, setSpecs] = useState<string[]>([]);
  useLayoutEffect(() => {
    const node = list.current!;
    const update = () => {
      setSpecs(
        Array.from(node.querySelectorAll("dd"), (entry) => {
          const text = getComputedStyle(entry);
          const px = (s: string) => Number(Number.parseFloat(s).toFixed(2)) + "px";
          return px(text.fontSize) + " ／ " + text.fontWeight + " ／ " + px(text.lineHeight);
        }),
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(node);
    update();
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <p>
        縦に組むと背表紙みたいです。横にするとスマホの上の帯にもすんなり収まります。どちらも和文はLINE
        Seed JPです。好きな言葉で試してみてください。
      </p>
      <figure className={guide.block}>
        <div className={styles.typeCase}>
          <div className={styles.specimen} data-vertical={vertical}>
            <span style={{ fontWeight: weight }}>{value || "　"}</span>
          </div>
          <div className={styles.adjust}>
            <label>
              見本にする言葉
              <input
                type="text"
                maxLength={40}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                autoComplete="off"
              />
            </label>
            <fieldset aria-label="文字の向き" className={guide.controls}>
              <button
                type="button"
                className={guide.button}
                aria-pressed={vertical}
                onClick={() => setVertical(true)}
              >
                縦書き
              </button>
              <button
                type="button"
                className={guide.button}
                aria-pressed={!vertical}
                onClick={() => setVertical(false)}
              >
                横書き
              </button>
            </fieldset>
            <fieldset aria-label="文字の太さ" className={guide.controls}>
              {[400, 700, 800].map((w) => (
                <button
                  type="button"
                  className={guide.button}
                  aria-pressed={w === weight}
                  key={w}
                  onClick={() => setWeight(w)}
                >
                  {w}
                </button>
              ))}
            </fieldset>
            <button
              type="button"
              className={guide.textButton}
              onClick={() => {
                setValue(sample);
                setWeight(700);
                setVertical(true);
              }}
            >
              最初の見本に戻す
            </button>
          </div>
        </div>
        <figcaption>
          図 07　和文と英数字は40文字まで。入力した言葉はこのページの中だけで使います。
        </figcaption>
      </figure>
      <dl className={styles.types} ref={list}>
        {types.map(([key, title, example], i) => (
          <div key={key}>
            <dt>
              {title}
              <small>{specs[i]}</small>
            </dt>
            <dd data-type={key}>{example}</dd>
          </div>
        ))}
      </dl>
      <p className={guide.caption}>
        左から文字の大きさと太さと行の高さです。この画面での値を表示しています。
      </p>
      <div className={guide.split}>
        <div>
          <h3>英字にだけ使う書体</h3>
          <p>
            英字の題字はDelogyです。円や直線の組み合わせが昔の画面を思い出させます。時刻や票数は日本語と一緒に読むので本文と同じ書体でそろえています。
          </p>
        </div>
        <div className={styles.alphabet}>
          <BookSignature textOnly />
          <span>第12回　AIの提案に2票</span>
          <span>0123456789　10.5％</span>
        </div>
      </div>
      <div className={guide.block}>
        <h3>手紙の筆跡</h3>
        <p>
          メモリアルロビーの手紙に使う書体です。名前を選ぶと、同じ一文とそれぞれの署名を読み比べられます。
        </p>
        <div className={styles.hands}>
          {letterHands.map(({ name, body, closing, signature }) => (
            <details key={name}>
              <summary>
                <span>{name}</span>
                <span>
                  {signature ? "本文" : "本文と署名"} <span lang="en">{body}</span>
                </span>
                {signature && (
                  <span>
                    署名 <span lang="en">{signature}</span>
                  </span>
                )}
              </summary>
              <div className={styles.letter} style={{ fontFamily: body }}>
                窓辺の席で、また一緒に本を読みましょう。
                <span className={signature && styles.autograph} style={{ fontFamily: signature }}>
                  {closing}
                </span>
              </div>
            </details>
          ))}
        </div>
      </div>
      <details>
        <summary>行の長さと字間</summary>
        <p>
          長い文章は一行40字くらいで組み始めます。上限は「水」を48字並べた長さです。句読点が行頭に出ないようにして短い見出しは各行の長さをそろえます。
        </p>
        <p>
          本文の太さは400で字間は書体のままです。見出しは700で大きな数字を目立たせるときには800も使います。ログイン画面の縦組みは文字の大きさの17％ずつ間を空けています。
        </p>
      </details>
    </>
  );
}

const states = ["検索結果", "読み込み中", "0件", "エラー"] as const;
const filters = [{ value: "all", label: "すべて", avatar: null }, ...options];

export function Controls() {
  const [term, setTerm] = useState("");
  const [winner, setWinner] = useState("all");
  const [state, setState] = useState<(typeof states)[number]>("検索結果");
  const [item, setItem] = useState<(typeof records)[number]>(records[0]);
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const busy = state === "読み込み中";
  const filtered = records.filter(
    (row) => (winner === "all" || row.winner.color === winner) && row.title.includes(term.trim()),
  );
  const empty = state === "0件" || !filtered.length;
  function reset() {
    setTerm("");
    setWinner("all");
    setState("検索結果");
    setNotice("絞り込みを解除しました");
    start.current?.focus();
  }
  return (
    <>
      <p>
        「図書室」で検索してから勝者にプラナを選んでみてください。0件になります。入力した言葉は残してあるので勝者だけを戻せばまた同じ議題が出てきます。
      </p>
      <div className={guide.block}>
        <div className={styles.search}>
          <div className={`${home.filters} ${styles.filters}`}>
            <label>
              全記録から検索
              <span className={home.search}>
                <input
                  type="search"
                  maxLength={100}
                  autoComplete="off"
                  placeholder="例　図書室"
                  value={term}
                  onChange={(e) => {
                    setTerm(e.currentTarget.value);
                    setState("検索結果");
                    setNotice("");
                  }}
                />
              </span>
            </label>
            <AvatarSelect
              positionerClassName={book.volume}
              label="勝者"
              value={winner}
              options={filters}
              onChange={(color) => {
                setWinner(color);
                setState("検索結果");
                setNotice("");
              }}
            />
          </div>
          <fieldset className={styles.caseControls} aria-label="結果欄の見本">
            {states.map((label, i) => (
              <button
                type="button"
                key={label}
                className={guide.textButton}
                aria-pressed={state === label}
                ref={i === 0 ? start : undefined}
                onClick={() => {
                  setState(label);
                  setNotice("");
                }}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <output className={styles.result} aria-atomic="true">
            {notice}
            {notice && "　"}
            {busy
              ? "記録を読み込んでいます。"
              : state === "エラー"
                ? ""
                : `架空の記録3件のうち${empty ? 0 : filtered.length}件を表示`}
          </output>
          <div aria-busy={busy} className={styles.results}>
            {busy ? (
              <PageTurn />
            ) : state === "エラー" ? (
              <ErrorPanel
                titleAs="h3"
                title="記録を読み込めませんでした"
                message="エラー表示の見本です。再試行すると検索結果に戻ります。"
                onRetry={() => {
                  setState("検索結果");
                  setNotice("読み込み直しました");
                  start.current?.focus();
                }}
              />
            ) : empty ? (
              <div className={common.emptyState}>
                <h3>該当する記録はありません</h3>
                <p>勝者を「すべて」に戻すか別の言葉で探してください。</p>
              </div>
            ) : (
              <ul className={styles.records}>
                {filtered.map((row) => (
                  <li key={row.date}>
                    <div>
                      <small>
                        {row.date}　勝者　{row.winner.name}
                      </small>
                      <strong>{row.title}</strong>
                    </div>
                    <button
                      type="button"
                      className={common.secondaryButton}
                      aria-label={row.title + " の記録を開く"}
                      aria-haspopup="dialog"
                      onClick={() => {
                        setItem(row);
                        dialog.current?.showModal();
                      }}
                    >
                      開く
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button"
            className={guide.button}
            disabled={!term && winner === "all" && state === "検索結果"}
            onClick={reset}
          >
            絞り込みを解除
          </button>
        </div>
        <p className={guide.caption}>
          3件だけの見本です。結果欄の上で読み込み中やエラーも試せます。実際の議事録には接続しません。
        </p>
      </div>
      <dialog
        className={styles.recordDialog}
        ref={dialog}
        aria-labelledby="example-title"
        closedby="any"
      >
        <div className={guide.dialogTitle}>
          <strong>議事録の見本</strong>
          <button
            type="button"
            className={guide.textButton}
            onClick={() => dialog.current?.close()}
          >
            閉じる
          </button>
        </div>
        <h3 id="example-title">{item.title}</h3>
        <p>
          {item.date}　勝者は{item.winner.name}です。
        </p>
      </dialog>
      <details>
        <summary>ボタンの違いを試す</summary>
        <p>
          「開く」にマウスを重ねると少し浮きます。そのまま押すと少し沈みます。Tabキーで選ぶと輪郭が付きます。何も絞り込んでいないときは解除ボタンが点線になって押せません。
        </p>
        <p>
          目次ではしおりが今の章を指します。新旧を比べるタブでは左右の矢印キーで隣の画面に移れます。読み込み中は結果の欄だけが待ち状態になります。
        </p>
      </details>
    </>
  );
}

export function KeyboardExample() {
  const [size, setSize] = useState(100);
  const [marked, setMarked] = useState(false);
  return (
    <>
      <p>
        Tabキーで次へ進みます。ひとつ戻りたいときはShiftを押したままTabです。枠が「しおりを挟む」に来たらスペースキーを押してみてください。
      </p>
      <div className={styles.keyboard}>
        <fieldset className={guide.controls} aria-label="見本の文字の大きさ">
          {[100, 150, 200].map((n) => (
            <button
              className={guide.button}
              type="button"
              aria-pressed={n === size}
              key={n}
              onClick={() => setSize(n)}
            >
              {n}％
            </button>
          ))}
        </fieldset>
        <div className={styles.largeText} style={{ fontSize: size + "%" }} data-marked={marked}>
          <strong>{records[0].title}</strong>
          <button
            className={guide.button}
            type="button"
            aria-pressed={marked}
            onClick={() => setMarked(!marked)}
          >
            しおりを挟む
          </button>
          <output>{marked ? "しおりがあります" : "しおりはありません"}</output>
        </div>
      </div>
      <p>
        ここで挟んだしおりは見本です。色や形が見えなくても状態が伝わるように短い文でも知らせます。読み上げにはボタンの名前と押されているかどうかの両方を渡します。
      </p>
      <details>
        <summary>文字を拡大したときとキーボードで使うとき</summary>
        <ul className={guide.ruleList}>
          <li>
            この見本の倍率を変えると議題とボタンと結果が一緒に大きくなります。ページ全体の拡大はブラウザーで試せます。
          </li>
          <li>
            Webの押せる範囲は原則44px四方以上。Androidでは48dp以上を取ります。図形や操作の輪郭は隣の色に対して3対1以上が目安です。
          </li>
          <li>
            Webの基本のフォーカス枠は太さ3pxで外側に3px離します。目次のように端に寄った場所では枠を内側に入れます。
          </li>
          <li>
            ダイアログはEscで閉じると元のボタンに戻れます。端末で動きを減らす設定を選ぶと前の章の紙もめくれなくなります。
          </li>
        </ul>
      </details>
    </>
  );
}
