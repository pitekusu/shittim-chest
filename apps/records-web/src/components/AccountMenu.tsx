import { CSPProvider } from "@base-ui/react/csp-provider";
import { Menu } from "@base-ui/react/menu";
import { useLayoutEffect, useState, type ReactElement, type RefObject } from "react";

import styles from "../styles/accountMenu.module.css";
import book from "../styles/book.module.css";
import { AccountIcon } from "./AccountIcon";

interface AccountMenuProps {
  readonly trigger: ReactElement;
  readonly dialog: RefObject<HTMLDialogElement | null>;
  readonly onReady: () => void;
  readonly onUserInfo: (pointer: boolean) => void;
  readonly onLogout: () => void;
  readonly logoutPending: boolean;
}

export default function AccountMenu({
  trigger,
  dialog,
  onReady,
  onUserInfo,
  onLogout,
  logoutPending,
}: AccountMenuProps) {
  const [pointer, setPointer] = useState(false);
  // Preserve a Tab stop or activation that happened while the menu chunk was loading.
  useLayoutEffect(onReady, [onReady]);
  return (
    <CSPProvider disableStyleElements>
      <Menu.Root
        modal={false}
        onOpenChange={(open, { event }) => {
          if (open) {
            setPointer(
              !event.type.startsWith("key") &&
                !(event.type === "click" && "detail" in event && event.detail === 0),
            );
          }
        }}
      >
        <Menu.Trigger render={trigger} disabled={logoutPending} />
        <Menu.Portal>
          <Menu.Positioner
            side="top"
            align="start"
            sideOffset={5}
            collisionPadding={12}
            className={styles.positioner}
          >
            <Menu.Popup
              aria-label="アカウント操作"
              className={`${styles.popup} ${book.menuPaper}`}
              data-pointer={pointer || undefined}
              finalFocus={() => !dialog.current?.open}
            >
              <Menu.Item
                className={styles.action}
                aria-haspopup="dialog"
                onClick={(event) => onUserInfo(event.detail > 0)}
              >
                <AccountIcon kind="user" />
                ユーザー情報
              </Menu.Item>
              <Menu.Separator className={styles.separator} />
              <Menu.Item className={styles.action} disabled={logoutPending} onClick={onLogout}>
                <AccountIcon kind="logout" />
                ログアウト
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </CSPProvider>
  );
}
