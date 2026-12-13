import { useEffect, useRef, useState, type PropsWithChildren } from "react";
import { Link, matchPath, useLocation, useMatch } from "react-router-dom";

import type { AvatarRef } from "../api/types";
import commonStyles from "../styles/common.module.css";
import styles from "../styles/layout.module.css";
import type { Theme } from "../theme";
import { Avatar } from "./Avatar";
import { BrandMark, ProductName } from "./Brand";
import { ParticipantPortraits } from "./ParticipantPortraits";
import { SystemInfoDialog } from "./SystemInfoDialog";

function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M19.2 15.2A8 8 0 0 1 8.8 4.8 8.2 8.2 0 1 0 19.2 15.2Z" />
    </svg>
  );
}

const destinations = [
  { to: "/", icon: "records", label: "議論の記録", short: "記録" },
  { to: "/insights", icon: "insights", label: "いろいろな記録", short: "いろいろ" },
  { to: "/momotalk", icon: "momotalk", label: "モモトーク", short: "モモトーク" },
  { to: "/memorial", icon: "memorial", label: "メモリアルロビー", short: "メモリアル" },
  { to: "/gallery", icon: "gallery", label: "生徒図鑑", short: "生徒図鑑" },
] as const;

const systemDestinations = [
  { to: "/admin", icon: "status", label: "サービス状態確認" },
  { to: "/admin/prompts", icon: "prompts", label: "プロンプト管理" },
] as const;

const pages = [...destinations, ...systemDestinations];

const iconPaths = {
  records: "M5 3h14v18H5zM8 8h8M8 12h8M8 16h5",
  insights: "M4 20h16M7 16V9M12 16V4M17 16v-5",
  momotalk: "M4 4h16v12H9l-5 4zM8 9h8M8 12h5",
  memorial: "M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15 8h.01",
  gallery: "M7 3h11v14H7zM4 7v14h10M12.5 6v6M9.5 9h6",
  status: "M2 12h5l3-8 4 16 3-8h5",
  prompts: "M4 6l6 6-6 6m9-1h7",
  about: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.3",
};

function NavigationIcon({ kind }: { readonly kind: keyof typeof iconPaths }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={styles.navigationIcon}>
      <path d={iconPaths[kind]} />
    </svg>
  );
}

function PageLink({
  page,
  current,
  mobile = false,
}: {
  readonly page: (typeof pages)[number];
  readonly current: "page" | "location" | undefined;
  readonly mobile?: boolean;
}) {
  return (
    <Link to={page.to} aria-current={current}>
      <NavigationIcon kind={page.icon} />
      <span>{mobile && "short" in page ? page.short : page.label}</span>
    </Link>
  );
}

function ArchiveBrand() {
  return (
    <Link className={styles.brandLink} to="/" aria-label="シッテムの箱 議事録">
      <svg viewBox="0 0 48 48" aria-hidden="true" fill="none">
        <path fill="currentColor" d="m2 27 22 14 22-14v6L24 47 2 33Z" />
        <path
          fillRule="evenodd"
          fill="var(--archive-blue)"
          d="M24 2 48 18 24 34 0 18ZM14 18l10 6.7L34 18l-10-6.7Z"
        />
      </svg>
      <span>シッテムの箱</span>
      <span className={styles.subtitle}>議事録</span>
    </Link>
  );
}

export function ThemeSwitch({
  theme,
  compact = false,
  onToggle,
}: {
  readonly theme: Theme;
  readonly compact?: boolean;
  readonly onToggle: () => void;
}) {
  const dark = theme === "dark";
  return (
    <button
      className={`${styles.themeSwitch} ${compact ? styles.themeSwitchCompact : ""}`}
      type="button"
      role="switch"
      aria-label="ダークモード"
      aria-checked={dark}
      onClick={onToggle}
    >
      {!compact && <span className={styles.themeSwitchLabel}>ダークモード</span>}
      <span className={styles.themeSwitchTrack} aria-hidden="true">
        <span className={styles.themeSwitchSun}>
          <SunIcon />
        </span>
        <span className={styles.themeSwitchMoon}>
          <MoonIcon />
        </span>
        <span className={styles.themeSwitchThumb} />
      </span>
    </button>
  );
}

export function Layout({
  children,
  displayName,
  avatar,
  onLogout,
  logoutPending = false,
  logoutError = null,
  theme,
  onThemeToggle,
}: PropsWithChildren<{
  readonly displayName: string;
  readonly avatar: AvatarRef;
  readonly onLogout: () => void;
  readonly logoutPending?: boolean;
  readonly logoutError?: string | null;
  readonly theme: Theme;
  readonly onThemeToggle: () => void;
}>) {
  const location = useLocation();
  // The large index icon and the selected link share one route match.
  const inRecord = useMatch("/records/:recordId");
  const current = pages.find(({ to }) =>
    matchPath({ path: to, end: to !== "/gallery" }, inRecord ? "/" : location.pathname),
  );
  const currentType = inRecord ? "location" : "page";
  const inMomotalk = current?.to === "/momotalk";
  const reading = current?.to === "/memorial" || inMomotalk;
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const mainContent = useRef<HTMLElement>(null);
  const systemDialog = useRef<HTMLDialogElement>(null);
  const [systemInfoOpen, setSystemInfoOpen] = useState(false);
  const openSystemInfo = (trigger: HTMLButtonElement) => {
    if (accountMenu.current?.open) {
      accountMenu.current.open = false;
      accountMenu.current.querySelector("summary")?.focus();
    } else {
      trigger.focus();
    }
    systemDialog.current?.showModal();
    setSystemInfoOpen(true);
  };
  useEffect(() => {
    const menu = accountMenu.current;
    if (menu) menu.open = false;
  }, [location.pathname]);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const menu = accountMenu.current;
      if (menu && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      const menu = accountMenu.current;
      if (event.key === "Escape" && menu?.open) {
        menu.open = false;
        menu.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);
  return (
    <div
      className={styles.appShell}
      data-reading={reading || undefined}
      data-momotalk={inMomotalk || undefined}
    >
      {!reading && <div className={commonStyles.backgroundGrid} aria-hidden="true" />}
      <header className={styles.mobileHeader}>
        <Link className={styles.mobileBrand} to="/">
          <BrandMark compact />
          <ProductName />
        </Link>
        <details className={styles.accountMenu} ref={accountMenu}>
          <summary
            aria-label="アカウントメニュー"
            onClick={(event) => {
              if (accountMenu.current && !accountMenu.current.open) {
                accountMenu.current.dataset.pointerEntry = String(event.detail > 0);
              }
            }}
          >
            <Avatar avatar={avatar} />
            <span aria-hidden="true">···</span>
          </summary>
          <div className={styles.accountMenuPanel}>
            <p className={styles.accountMenuName}>{displayName}</p>
            <nav aria-label="アカウント操作">
              {systemDestinations.map(({ to, label }) => (
                <Link key={to} to={to}>
                  {label}
                </Link>
              ))}
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={(event) => openSystemInfo(event.currentTarget)}
              >
                システム構成
              </button>
              <Link to="/privacy-policy">プライバシーポリシー</Link>
              <Link to="/data-deletion">データ削除の申請</Link>
            </nav>
            <ThemeSwitch theme={theme} onToggle={onThemeToggle} />
            <button
              className={commonStyles.secondaryButton}
              type="button"
              disabled={logoutPending}
              onClick={() => {
                if (accountMenu.current) {
                  accountMenu.current.open = false;
                  accountMenu.current.querySelector("summary")?.focus();
                }
                onLogout();
              }}
            >
              {logoutPending ? "ログアウト中…" : "ログアウト"}
            </button>
          </div>
        </details>
      </header>
      <aside className={styles.sidebar} aria-label="主要ナビゲーション">
        <div className={styles.masthead}>
          <button
            type="button"
            className={styles.skipLink}
            onClick={() => mainContent.current?.focus()}
          >
            本文へ移動
          </button>
          <ArchiveBrand />
          <span className={styles.wordmark} lang="en" aria-hidden="true">
            THE SHITTIM CHEST
          </span>
        </div>
        <nav className={styles.sidebarNavigation} aria-label="記録とシステム">
          {current && <NavigationIcon kind={current.icon} />}
          <div className={styles.primaryNavigation}>
            {destinations.map((page) => (
              <PageLink
                key={page.to}
                page={page}
                current={current === page ? currentType : undefined}
              />
            ))}
          </div>
          <section className={styles.systemAccess} aria-labelledby="system-access-label">
            <h2 id="system-access-label">システム</h2>
            {systemDestinations.map((page) => (
              <PageLink key={page.to} page={page} current={current === page ? "page" : undefined} />
            ))}
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={(event) => openSystemInfo(event.currentTarget)}
            >
              <NavigationIcon kind="about" />
              システム構成
            </button>
          </section>
        </nav>
        <div className={styles.sidebarFooter}>
          <div className={styles.portraitSpace}>
            <ParticipantPortraits className={styles.portraits} />
          </div>
          <ThemeSwitch theme={theme} onToggle={onThemeToggle} />
          <div className={styles.account}>
            <Avatar avatar={avatar} />
            <bdi>{displayName}</bdi>
            <button type="button" disabled={logoutPending} onClick={onLogout}>
              {logoutPending ? "ログアウト中…" : "ログアウト"}
            </button>
          </div>
        </div>
      </aside>
      <main ref={mainContent} className={styles.mainContent} id="main-content" tabIndex={-1}>
        {logoutError && (
          <div className={styles.logoutError} role="alert">
            <p>{logoutError}</p>
            <button
              className={commonStyles.secondaryButton}
              type="button"
              disabled={logoutPending}
              onClick={onLogout}
            >
              もう一度ログアウト
            </button>
          </div>
        )}
        {children}
      </main>
      <nav className={styles.mobileNav} aria-label="モバイルナビゲーション">
        {destinations.map((page) => (
          <PageLink
            key={page.to}
            page={page}
            current={!inRecord && current === page ? "page" : undefined}
            mobile
          />
        ))}
      </nav>
      <SystemInfoDialog
        dialogRef={systemDialog}
        open={systemInfoOpen}
        onClose={() => setSystemInfoOpen(false)}
      />
    </div>
  );
}
