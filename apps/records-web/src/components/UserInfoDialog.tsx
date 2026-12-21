import { lazy, Suspense, type RefObject } from "react";

import type { AvatarRef } from "../api/types";
import book from "../styles/book.module.css";
import styles from "../styles/userInfo.module.css";
import { AccountIcon } from "./AccountIcon";
import { Avatar } from "./Avatar";
import { ArchiveSeal } from "./Brand";
import { RouteChunkBoundary } from "./RouteChunkBoundary";

const DiscordProfile = lazy(() => import("./DiscordProfile"));

export function UserInfoDialog({
  dialogRef,
  open,
  csrfToken,
  avatar,
  displayName,
  onClose,
}: {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly open: boolean;
  readonly csrfToken: string;
  readonly avatar: AvatarRef;
  readonly displayName: string;
  readonly onClose: () => void;
}) {
  const close = () => dialogRef.current?.close();
  return (
    <dialog
      className={`${styles.dialog} ${book.volume}`}
      ref={dialogRef}
      aria-labelledby="user-info-title"
      closedby="any"
      onClose={onClose}
    >
      <div className={styles.spread}>
        <div className={`${book.coverMaterial} ${styles.cover}`}>
          <h2 id="user-info-title">
            ユーザー
            <wbr />
            情報
          </h2>
          <div className={styles.identity}>
            <span className={styles.avatar} aria-hidden="true">
              <Avatar avatar={avatar} />
            </span>
            <div className={styles.name}>
              <span>議事録での表示名</span>
              <bdi>{displayName}</bdi>
            </div>
          </div>
          <div className={styles.signature} aria-hidden="true">
            <ArchiveSeal className={styles.seal} />
            シッテムの箱
            <br />
            議事録
          </div>
        </div>
        <div className={styles.page}>
          <header>
            <h3>ログイン時のDiscord情報</h3>
            <button type="button" className={styles.close} aria-label="閉じる" onClick={close}>
              <AccountIcon kind="close" />
            </button>
          </header>
          {open && (
            <RouteChunkBoundary>
              <Suspense
                fallback={
                  <output className={styles.notice}>ユーザー情報を読み込んでいます。</output>
                }
              >
                <DiscordProfile csrfToken={csrfToken} onClose={close} />
              </Suspense>
            </RouteChunkBoundary>
          )}
        </div>
      </div>
    </dialog>
  );
}
