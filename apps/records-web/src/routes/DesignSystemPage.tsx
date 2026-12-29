import { CSPProvider } from "@base-ui/react/csp-provider";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";

import { ArchiveSeal, BookIndex } from "../components/Brand";
import { ThemeSwitch } from "../components/Layout";
import { Brand, Colophon, Icons, LayoutExample, Platforms } from "../design/Plates";
import { Motion } from "../design/Motion";
import { Controls, KeyboardExample, TypeSpecimen } from "../design/Playground";
import { Colors, Materials } from "../design/Colors";
import { Evolution } from "../design/Evolution";
import { chapters, numberOf, type ChapterId } from "../design/chapters";
import { setPublicPageMetadata } from "../lib/pageMetadata";
import book from "../styles/book.module.css";
import common from "../styles/common.module.css";
import styles from "../design/guide.module.css";
import type { Theme } from "../theme";

function Introduction() {
  return (
    <div className={styles.intro}>
      <div>
        <ChapterHeading index={0} />
        <p>
          シッテムの箱では3人のAIが一つの議題をめぐって話し合います。結論が出た後で「あのとき誰が何を言ってたっけ」と思ったら議事録の出番です。
        </p>
        <p>
          前に読んだところを探すには目次としおりがあるといい。長い話を読むなら無地の紙がいい。あれこれ考えたら一冊の本になりました。
        </p>
        <Link className={styles.forward} to="#evolution">
          昔の画面を見る <span aria-hidden="true">→</span>
        </Link>
      </div>
      <figure>
        <div className={styles.volume} aria-hidden="true">
          <BookIndex className={styles.tabs} />
          <span className={styles.bookTitle}>
            シッテムの箱<span>議事録</span>
          </span>
          <ArchiveSeal className={styles.bookSeal} />
        </div>
        <figcaption>図 01　表紙の小口に並ぶ3色は話し手の目印。</figcaption>
      </figure>
    </div>
  );
}

const contents = {
  philosophy: Introduction,
  evolution: Evolution,
  brand: Brand,
  colors: Colors,
  materials: Materials,
  typography: TypeSpecimen,
  layout: LayoutExample,
  icons: Icons,
  components: Controls,
  motion: Motion,
  accessibility: KeyboardExample,
  platforms: Platforms,
  colophon: Colophon,
} satisfies Record<ChapterId, (props: { readonly theme: Theme }) => React.JSX.Element>;

function ChapterHeading({ index }: { readonly index: number }) {
  const { id, title, label } = chapters[index]!;
  return (
    <h2 id={id} tabIndex={-1}>
      <span>
        第 {numberOf(index)} 章　{index === 0 ? "デザインの考え方" : label}
      </span>
      {title}
    </h2>
  );
}

function ChapterLinks({
  current,
  close,
}: {
  readonly current: number;
  readonly close?: () => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const link = list.current?.querySelector("[aria-current]");
    const region = list.current?.closest("aside,dialog");
    if (!link || !region || !region.clientHeight) return;
    // しおりを追うために本文までスクロールしない。
    const row = link.getBoundingClientRect();
    const bounds = region.getBoundingClientRect();
    if (row.bottom > bounds.bottom || row.top < bounds.top) {
      region.scrollTop += row.top - bounds.top - (bounds.height - row.height) / 2;
    }
  }, [current]);
  return (
    <nav className={styles.toc} aria-label="章の目次">
      <ol ref={list}>
        {chapters.map(({ id, label }, index) => (
          <li key={id}>
            <Link
              to={`#${id}`}
              onClick={close}
              aria-current={current === index ? "location" : undefined}
            >
              <span>{numberOf(index)}</span>
              {label}
            </Link>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function useChapter() {
  const { hash, key } = useLocation();
  const navigation = useNavigationType();
  const [current, setCurrent] = useState(0);
  const previousHash = useRef(hash);
  useLayoutEffect(() => {
    const chapter = chapters.find(({ id }) => hash === `#${id}`);
    if (chapter) {
      const heading = document.getElementById(chapter.id);
      heading?.scrollIntoView({ behavior: "instant" });
      heading?.focus({ preventScroll: true });
    } else if (navigation === "PUSH" || previousHash.current) {
      // 戻る操作ではブラウザーが復元するスクロール位置を保つ。
      if (navigation === "PUSH") window.scrollTo(0, 0);
      document.getElementById("guide-title")?.focus({ preventScroll: true });
    }
    previousHash.current = hash;
  }, [hash, key, navigation]);
  useEffect(() => {
    const headings = chapters.map(({ id }) => document.getElementById(id));
    let frame = 0;
    const update = () => {
      const bottom =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
      // 文字拡大時も固定目次の下に着いた見出しを現在地として扱う。
      const margin = Number.parseFloat(getComputedStyle(headings[0]!).scrollMarginTop);
      const edge = Math.max(margin + 1, Math.min(220, window.innerHeight * 0.35));
      const index = headings.findLastIndex((el) => el && el.getBoundingClientRect().top <= edge);
      setCurrent(bottom ? chapters.length - 1 : Math.max(0, index));
      frame = 0;
    };
    const schedule = () => {
      frame ||= window.requestAnimationFrame(update);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(document.body);
    window.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);
  return current;
}

export default function DesignSystemPage({
  theme,
  onThemeToggle,
}: {
  readonly theme: Theme;
  readonly onThemeToggle: () => void;
}) {
  const current = useChapter();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    setPublicPageMetadata(
      "デザインシステム",
      "/design-system",
      "紺の布表紙とアカシアの蔵書印。シッテムの箱の装丁を新旧の画面や書体と配色の見本で紹介します。",
    );
  }, []);

  return (
    <div className={`${book.binding} ${book.volume} ${styles.guide} ${common.japaneseText}`}>
      <Link to="#philosophy" className={styles.skip}>
        本文へ移動
      </Link>
      <div className={styles.frame}>
        <aside className={styles.index} aria-label="装丁の目次">
          <ArchiveSeal className={styles.indexSeal} />
          <h1 id="guide-title" tabIndex={-1}>
            シッテムの箱の装丁
          </h1>
          <div className={styles.desktop}>
            <div className={styles.contentsLabel}>目次</div>
            <ChapterLinks current={current} />
          </div>
          <button
            type="button"
            className={styles.menu}
            aria-haspopup="dialog"
            onClick={() => {
              const drawer = dialog.current;
              drawer?.showModal();
              drawer?.querySelector<HTMLAnchorElement>("a[aria-current]")?.focus();
            }}
          >
            <span aria-hidden="true">
              {numberOf(current)} / {chapters.length}
            </span>{" "}
            目次
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M2 5h16M2 10h16M2 15h16" />
            </svg>
          </button>
        </aside>
        <dialog className={styles.drawer} ref={dialog} aria-label="目次" closedby="any">
          <div className={styles.drawerTitle}>
            目次
            <button type="button" onClick={() => dialog.current?.close()}>
              閉じる
            </button>
          </div>
          <ChapterLinks current={current} close={() => dialog.current?.close()} />
        </dialog>
        <div className={styles.sheet}>
          <header className={styles.runningHead}>
            <div>
              <Link to="/">議事録へ</Link>
              <span>デザインシステム</span>
            </div>
            <ThemeSwitch compact theme={theme} onToggle={onThemeToggle} />
          </header>
          <CSPProvider disableStyleElements>
            <main aria-labelledby="guide-title" className={common.japaneseProse}>
              {chapters.map(({ id }, index) => {
                const Content = contents[id];
                return (
                  <section key={id} aria-labelledby={id} className={styles.chapter}>
                    {index > 0 && <ChapterHeading index={index} />}
                    <Content theme={theme} />
                  </section>
                );
              })}
            </main>
          </CSPProvider>
          <footer className={styles.footer}>
            <Link to="#philosophy">最初の章へ戻る ↑</Link>
            <Link to="/terms">利用規約</Link>
            <Link to="/privacy-policy">プライバシーポリシー</Link>
            <Link to="/data-deletion">データ削除の申請</Link>
          </footer>
        </div>
      </div>
    </div>
  );
}
