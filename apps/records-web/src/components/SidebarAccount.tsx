import { lazy, Suspense, useCallback, useRef, type RefObject } from "react";

import type { AvatarRef } from "../api/types";
import styles from "../styles/layout.module.css";
import { AccountIcon } from "./AccountIcon";
import { Avatar } from "./Avatar";
import { RouteChunkBoundary } from "./RouteChunkBoundary";

const AccountMenu = lazy(() => import("./AccountMenu"));

export function SidebarAccount({
  triggerRef,
  dialog,
  displayName,
  avatar,
  onUserInfo,
  onLogout,
  logoutPending,
}: {
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly dialog: RefObject<HTMLDialogElement | null>;
  readonly displayName: string;
  readonly avatar: AvatarRef;
  readonly onUserInfo: (pointer: boolean) => void;
  readonly onLogout: () => void;
  readonly logoutPending: boolean;
}) {
  const pending = useRef<"focus" | "open" | null>(null);
  const onReady = useCallback(() => {
    const intent = pending.current;
    pending.current = null;
    if (intent) triggerRef.current?.focus({ preventScroll: true });
    if (intent === "open") triggerRef.current?.click();
  }, [triggerRef]);
  const button = {
    type: "button",
    className: styles.accountButton,
    "aria-label": logoutPending ? undefined : `アカウントメニュー　${displayName}`,
    "aria-haspopup": "menu",
    disabled: logoutPending,
  } as const;
  const label = (
    <>
      <span className={styles.accountAvatar} aria-hidden="true">
        <Avatar avatar={avatar} />
      </span>
      <bdi>{logoutPending ? "ログアウト中…" : displayName}</bdi>
      <AccountIcon kind="chevrons" />
    </>
  );
  return (
    <div className={styles.account}>
      <RouteChunkBoundary>
        <Suspense
          fallback={
            <button
              {...button}
              aria-busy="true"
              onFocus={() => {
                pending.current = "focus";
              }}
              onBlur={() => {
                pending.current = null;
              }}
              onClick={() => {
                pending.current = "open";
              }}
            >
              {label}
            </button>
          }
        >
          <AccountMenu
            trigger={
              <button {...button} ref={triggerRef}>
                {label}
              </button>
            }
            dialog={dialog}
            onReady={onReady}
            onUserInfo={onUserInfo}
            onLogout={onLogout}
            logoutPending={logoutPending}
          />
        </Suspense>
      </RouteChunkBoundary>
    </div>
  );
}
