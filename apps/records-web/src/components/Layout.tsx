import { useEffect, useRef, useState, useSyncExternalStore, type PropsWithChildren } from "react";
import { Link, NavLink, useLocation, useMatch } from "react-router-dom";

import type { AvatarRef } from "../api/types";
import book from "../styles/book.module.css";
import commonStyles from "../styles/common.module.css";
import styles from "../styles/layout.module.css";
import type { Theme } from "../theme";
import { AccountIcon } from "./AccountIcon";
import { Avatar } from "./Avatar";
import { ArchiveSeal, BookSignature } from "./Brand";
import { SidebarAccount } from "./SidebarAccount";
import { SystemInfoDialog } from "./SystemInfoDialog";
import { UserInfoDialog } from "./UserInfoDialog";

// The desktop menu uses a portal. Unmount it at the same breakpoint as the sidebar.
const mobileQuery = "(max-width: 767px)";
function subscribeNavigation(onChange: () => void) {
  const query = window.matchMedia(mobileQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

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

export const destinations = [
  { to: "/", icon: "records", label: "議論の記録", short: "記録" },
  { to: "/insights", icon: "insights", label: "いろいろな記録", short: "いろいろ" },
  { to: "/momotalk", icon: "momotalk", label: "モモトーク", short: "モモトーク" },
  { to: "/memorial", icon: "memorial", label: "メモリアルロビー", short: "メモリアル" },
  { to: "/gallery", icon: "gallery", label: "生徒図鑑", short: "生徒図鑑" },
] as const;

const systemDestinations = [
  { to: "/admin", label: "サービス状態確認" },
  { to: "/admin/prompts", label: "プロンプト管理" },
] as const;

const iconPaths = {
  records: "M5 3h14v18H5zM8 8h8M8 12h8M8 16h5",
  insights: "M4 20h16M7 16V9M12 16V4M17 16v-5",
  momotalk: "M4 4h16v12H9l-5 4zM8 9h8M8 12h5",
  memorial: "M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15 8h.01",
  gallery: "M7 3h11v14H7zM4 7v14h10M12.5 6v6M9.5 9h6",
  about: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.3",
};

export function NavigationIcon({ kind }: { readonly kind: keyof typeof iconPaths }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" className={styles.navigationIcon}>
      <path d={iconPaths[kind]} />
    </svg>
  );
}

function PrimaryLinks({ mobile = false }: { readonly mobile?: boolean }) {
  const inRecord = useMatch("/records/:recordId");
  return destinations.map(({ to, icon, label, short }) => {
    const content = (
      <>
        {mobile && <NavigationIcon kind={icon} />}
        <span>{mobile ? short : label}</span>
      </>
    );
    // A record belongs to the archive even though its URL is outside the list route.
    if (to === "/" && inRecord && !mobile) {
      return (
        <Link key={to} to={to} aria-current="location">
          {content}
        </Link>
      );
    }
    return (
      <NavLink key={to} to={to} end={to !== "/gallery"}>
        {content}
      </NavLink>
    );
  });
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
      <span className={styles.themeSwitchLabel}>ダークモード</span>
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
  csrfToken,
  displayName,
  avatar,
  onLogout,
  logoutPending = false,
  logoutError = null,
  theme,
  onThemeToggle,
}: PropsWithChildren<{
  readonly csrfToken: string;
  readonly displayName: string;
  readonly avatar: AvatarRef;
  readonly onLogout: () => void;
  readonly logoutPending?: boolean;
  readonly logoutError?: string | null;
  readonly theme: Theme;
  readonly onThemeToggle: () => void;
}>) {
  const location = useLocation();
  const inMemorial = useMatch("/memorial") !== null;
  const inMomotalk = useMatch("/momotalk") !== null;
  const inGallery = useMatch("/gallery/:cardId?") !== null;
  const inInsights = useMatch("/insights") !== null;
  const inPrompts = useMatch("/admin/prompts") !== null;
  const inStatus = useMatch("/admin") !== null;
  const inList = useMatch("/") !== null;
  const inRecord = useMatch("/records/:recordId") !== null;
  const inArchive = inList || inRecord;
  const reading =
    inArchive || inMemorial || inMomotalk || inGallery || inInsights || inPrompts || inStatus;
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const accountTrigger = useRef<HTMLButtonElement>(null);
  const mobile = useSyncExternalStore(
    subscribeNavigation,
    () => window.matchMedia(mobileQuery).matches,
  );
  const userDialog = useRef<HTMLDialogElement>(null);
  const [userInfoOpen, setUserInfoOpen] = useState(false);
  const mainContent = useRef<HTMLElement>(null);
  const systemDialog = useRef<HTMLDialogElement>(null);
  const sidebarSystemButton = useRef<HTMLButtonElement>(null);
  const [systemInfoOpen, setSystemInfoOpen] = useState(false);
  const focusOpener = (trigger: HTMLButtonElement | null) => {
    if (accountMenu.current?.open) {
      accountMenu.current.open = false;
      accountMenu.current.querySelector("summary")?.focus({ preventScroll: true });
    } else {
      trigger?.focus({ preventScroll: true });
    }
  };
  const openUserInfo = (pointer: boolean) => {
    focusOpener(accountTrigger.current);
    if (userDialog.current) {
      userDialog.current.dataset.pointer = String(pointer);
      userDialog.current.showModal();
      userDialog.current.scrollTop = 0;
      setUserInfoOpen(true);
    }
  };
  const openSystemInfo = (trigger: HTMLButtonElement) => {
    focusOpener(trigger);
    systemDialog.current?.showModal();
    setSystemInfoOpen(true);
  };
  const restoreOpener = (desktopTrigger: HTMLButtonElement | null) => {
    // The original trigger can disappear when navigation switches layouts.
    const opener = desktopTrigger?.getClientRects().length
      ? desktopTrigger
      : accountMenu.current?.querySelector("summary");
    opener?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const menu = accountMenu.current;
    if (menu) menu.open = false;
  }, [location.pathname, mobile]);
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
      className={
        inArchive || inPrompts || inStatus || inMemorial || inGallery
          ? `${styles.appShell} ${book.volume}`
          : styles.appShell
      }
      data-journal={inArchive || undefined}
      data-reading={reading || undefined}
      data-status={inStatus || undefined}
      data-memorial={inMemorial || undefined}
      data-insights={inInsights || undefined}
      data-gallery={inGallery || undefined}
      data-momotalk={inMomotalk || undefined}
    >
      {!reading && theme === "dark" && (
        <div className={commonStyles.backgroundGrid} aria-hidden="true" />
      )}
      <header className={styles.mobileHeader} data-mobile-bar="">
        <Link className={styles.mobileBrand} to="/">
          <BookSignature textOnly />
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
          <div className={`${styles.accountMenuPanel} ${book.menuPaper} ${styles.bookControls}`}>
            <p className={styles.accountMenuName}>
              <bdi>{displayName}</bdi>
            </p>
            <nav aria-label="アカウント操作">
              <button
                type="button"
                aria-haspopup="dialog"
                disabled={logoutPending}
                onClick={(event) => openUserInfo(event.detail > 0)}
              >
                <AccountIcon kind="user" />
                ユーザー情報
              </button>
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
              <Link to="/terms">利用規約</Link>
              <Link to="/privacy-policy">プライバシーポリシー</Link>
              <Link to="/data-deletion">データ削除の申請</Link>
              <Link to="/arona" state={{ fromRecords: true }}>
                ？？？
              </Link>
            </nav>
            <ThemeSwitch theme={theme} onToggle={onThemeToggle} />
            <button
              className={styles.mobileLogout}
              type="button"
              disabled={logoutPending}
              onClick={() => {
                focusOpener(null);
                onLogout();
              }}
            >
              <AccountIcon kind="logout" />
              {logoutPending ? "ログアウト中…" : "ログアウト"}
            </button>
          </div>
        </details>
      </header>
      <aside className={styles.sidebar} data-archive-sidebar="" aria-label="主要ナビゲーション">
        <button
          type="button"
          className={styles.skipLink}
          onClick={() => mainContent.current?.focus()}
        >
          本文へ移動
        </button>
        <Link className={styles.brandLink} to="/" aria-label="シッテムの箱 議事録">
          <span className={styles.identity}>
            <span className={styles.product}>シッテムの箱</span>
            <span className={styles.edition}>議事録</span>
          </span>
          <ArchiveSeal className={styles.imprint} />
        </Link>

        <nav className={styles.sidebarNavigation} aria-label="記録とシステム">
          <div className={styles.primaryNavigation}>
            <PrimaryLinks />
          </div>
          <section className={styles.systemAccess} aria-labelledby="system-access-label">
            <h2 id="system-access-label">システム</h2>
            {systemDestinations.map(({ to, label }) => (
              <NavLink key={to} to={to} end>
                <span>{label}</span>
              </NavLink>
            ))}
            <button
              ref={sidebarSystemButton}
              type="button"
              aria-haspopup="dialog"
              onClick={(event) => openSystemInfo(event.currentTarget)}
            >
              システム構成
              <NavigationIcon kind="about" />
            </button>
          </section>
        </nav>

        <div className={`${styles.sidebarFooter} ${styles.bookControls}`}>
          <Link className={styles.viewerLink} to="/arona" state={{ fromRecords: true }}>
            ？？？
          </Link>
          <ThemeSwitch theme={theme} onToggle={onThemeToggle} />
          {!mobile && (
            <SidebarAccount
              triggerRef={accountTrigger}
              dialog={userDialog}
              displayName={displayName}
              avatar={avatar}
              onUserInfo={openUserInfo}
              onLogout={onLogout}
              logoutPending={logoutPending}
            />
          )}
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
      <nav className={styles.mobileNav} data-mobile-bar="" aria-label="モバイルナビゲーション">
        <PrimaryLinks mobile />
      </nav>
      <SystemInfoDialog
        dialogRef={systemDialog}
        open={systemInfoOpen}
        onClose={() => {
          setSystemInfoOpen(false);
          restoreOpener(sidebarSystemButton.current);
        }}
      />
      <UserInfoDialog
        dialogRef={userDialog}
        open={userInfoOpen}
        csrfToken={csrfToken}
        avatar={avatar}
        displayName={displayName}
        onClose={() => {
          setUserInfoOpen(false);
          restoreOpener(accountTrigger.current);
        }}
      />
    </div>
  );
}
