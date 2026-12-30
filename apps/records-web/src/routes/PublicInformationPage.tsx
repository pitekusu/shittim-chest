import { useEffect, useLayoutEffect, useRef } from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";

import { ArchiveSeal, BookIndex } from "../components/Brand";
import { ThemeSwitch } from "../components/Layout";
import { PublicDocument, PublicNavigation } from "../components/PublicDocument";
import { pages, type PublicPage } from "../data/legalDocuments";
import { setPublicPageMetadata } from "../lib/pageMetadata";
import book from "../styles/book.module.css";
import common from "../styles/common.module.css";
import styles from "../styles/public-information.module.css";
import type { Theme } from "../theme";

export default function PublicInformationPage({
  page,
  theme,
  onThemeToggle,
}: {
  readonly page: PublicPage;
  readonly theme: Theme;
  readonly onThemeToggle: () => void;
}) {
  const { title, path, description } = pages[page];
  const { hash } = useLocation();
  const navigation = useNavigationType();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    setPublicPageMetadata(title, path, description);
  }, [title, path, description]);

  useLayoutEffect(() => {
    // 直接開いたリンクの見出しは、遅延読み込みの完了後に初めて存在する。
    const target = hash && document.getElementById(hash.slice(1));
    if (target && target.matches("h1, h2")) {
      target.scrollIntoView({ behavior: "instant" });
      target.focus({ preventScroll: true });
    } else if (navigation === "PUSH") {
      window.scrollTo(0, 0);
      heading.current?.focus({ preventScroll: true });
    }
  }, [hash, navigation, page]);

  return (
    <div className={`${book.binding} ${styles.guide} ${common.japaneseText}`}>
      <BookIndex className={styles.index} />
      <div className={styles.frame}>
        <header id="top" className={styles.header}>
          <a className={styles.skip} href="#page-title">
            本文へ移動
          </a>
          <Link to="/" className={styles.brand} aria-label="シッテムの箱 議事録へ">
            <ArchiveSeal className={styles.seal} />
            <span>シッテムの箱</span>
          </Link>
          <ThemeSwitch compact theme={theme} onToggle={onThemeToggle} />
          <PublicNavigation page={page} />
        </header>
        <PublicDocument page={page} heading={heading} />
        <footer className={styles.footer}>
          <a href="#top">ページの先頭へ</a>
          <Link to="/">議事録へ戻る</Link>
        </footer>
      </div>
    </div>
  );
}
