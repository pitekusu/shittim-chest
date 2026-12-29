import { Link, Navigate, useLocation } from "react-router-dom";

import type { SessionResponse } from "../api/types";
import { BookCover } from "../components/Brand";
import { ThemeSwitch } from "../components/Layout";
import { isLoginDestination, setLoginTransitionPending } from "../lib/authTransition";
import book from "../styles/book.module.css";
import layout from "../styles/layout.module.css";
import styles from "../styles/login.module.css";
import type { Theme } from "../theme";

export function SessionPending() {
  return (
    <main
      className={`${book.binding} ${book.volume}`}
      aria-labelledby="login-title"
      aria-busy="true"
    >
      <div className={book.spread}>
        <BookCover titleId="login-title" />
        <div className={styles.entry}>
          <p className={styles.pending}>
            <output>
              議事録を
              <wbr />
              開いています
            </output>
          </p>
        </div>
      </div>
    </main>
  );
}

export function LoginPage({
  session,
  theme,
  onThemeToggle,
}: {
  readonly session: SessionResponse;
  readonly theme: Theme;
  readonly onThemeToggle: () => void;
}): React.JSX.Element {
  const location = useLocation();
  if (session.authenticated) {
    return <Navigate to="/" replace />;
  }

  const requestedPath =
    typeof location.state === "object" &&
    location.state !== null &&
    "from" in location.state &&
    typeof location.state.from === "string"
      ? location.state.from
      : "/";
  const returnTo = isLoginDestination(requestedPath) ? requestedPath : "/";
  const startPath = `/api/v1/auth/discord/start?returnTo=${encodeURIComponent(returnTo)}`;

  return (
    <main
      className={`${book.binding} ${book.volume} ${styles.login}`}
      aria-labelledby="login-title"
    >
      <div className={book.spread}>
        <BookCover titleId="login-title" idle />
        <div className={`${styles.appearance} ${layout.bookControls}`}>
          <ThemeSwitch compact theme={theme} onToggle={onThemeToggle} />
        </div>
        <div className={styles.entry}>
          <a
            className={styles.action}
            href={startPath}
            onClick={(event) => {
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              setLoginTransitionPending(true);
            }}
          >
            <span>
              Discordで
              <wbr />
              ログイン
            </span>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M2 12h19m-7-7 7 7-7 7" stroke="currentColor" strokeWidth="1.75" />
            </svg>
          </a>
          <nav className={styles.policies} aria-label="公開資料">
            <Link to="/terms">利用規約</Link>
            <Link to="/privacy-policy">プライバシーポリシー</Link>
            <Link to="/data-deletion">データ削除の申請</Link>
            <Link to="/design-system">デザインシステム</Link>
            <Link to="/arona" state={{ fromRecords: true }}>
              ？？？
            </Link>
          </nav>
        </div>
      </div>
    </main>
  );
}
