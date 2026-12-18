import { Link, Navigate, useLocation } from "react-router-dom";

import type { SessionResponse } from "../api/types";
import { ThemeSwitch } from "../components/Layout";
import { LOGIN_TRANSITION_KEY } from "../lib/authTransition";
import styles from "../styles/login.module.css";
import type { Theme } from "../theme";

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
  const returnTo =
    requestedPath === "/" ||
    requestedPath === "/insights" ||
    requestedPath === "/momotalk" ||
    requestedPath === "/admin" ||
    requestedPath === "/admin/prompts" ||
    requestedPath === "/memorial" ||
    requestedPath === "/gallery" ||
    /^\/gallery\/[A-Za-z0-9_-]{80}$/u.test(requestedPath) ||
    /^\/records\/[A-Za-z0-9_-]{43}$/.test(requestedPath)
      ? requestedPath
      : "/";
  const startPath = `/api/v1/auth/discord/start?returnTo=${encodeURIComponent(returnTo)}`;

  return (
    <main className={styles.login} aria-labelledby="login-title">
      <div className={styles.spread}>
        <header className={styles.cover}>
          <h1 id="login-title" className={styles.title}>
            シッテムの箱 <span>議事録</span>
          </h1>
          <p className={styles.signature} lang="en">
            <span className={styles.imprint} aria-hidden="true" />
            <span>Shittim Chest</span> <span>Archive</span>
          </p>
        </header>
        <div className={styles.appearance}>
          <ThemeSwitch compact theme={theme} onToggle={onThemeToggle} />
        </div>
        <div className={styles.entry}>
          <a
            className={styles.action}
            href={startPath}
            onClick={() => sessionStorage.setItem(LOGIN_TRANSITION_KEY, "pending")}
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
          <nav className={styles.policies} aria-label="プライバシーとデータ削除">
            <Link to="/privacy-policy">プライバシーポリシー</Link>
            <Link to="/data-deletion">データ削除の申請</Link>
          </nav>
        </div>
      </div>
    </main>
  );
}
