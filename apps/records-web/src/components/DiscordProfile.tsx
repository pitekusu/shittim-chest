import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { Link } from "react-router-dom";

import { getDiscordProfile } from "../api/session";
import type { DiscordProfile as Profile } from "../api/types";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { formatCompletedDateTime } from "../lib/dateTime";
import common from "../styles/common.module.css";
import styles from "../styles/userInfo.module.css";
import { AccountIcon } from "./AccountIcon";

function LoginNames({ names }: Pick<Profile, "names">) {
  if (!names) {
    return (
      <div className={styles.notice}>
        <strong>名前の詳細は次のログインから表示されます</strong>
        <p>今すぐ確認するには、ログアウトしてからDiscordでログインし直してください。</p>
      </div>
    );
  }
  return (
    <dl className={styles.names}>
      <div>
        <dt>ユーザー名</dt>
        <dd>
          <bdi dir="ltr">@{names.username}</bdi>
        </dd>
      </div>
      <div>
        <dt>Discordの表示名</dt>
        <dd>{names.globalName ? <bdi>{names.globalName}</bdi> : <span>未設定</span>}</dd>
      </div>
      <div>
        <dt>
          サーバーの
          <wbr />
          ニックネーム
        </dt>
        <dd>{names.guildNickname ? <bdi>{names.guildNickname}</bdi> : <span>未設定</span>}</dd>
      </div>
    </dl>
  );
}

export default function DiscordProfile({
  csrfToken,
  onClose,
}: {
  readonly csrfToken: string;
  readonly onClose: () => void;
}) {
  // Each opening has its own short-lived query. Never key the cache by a cookie or a name.
  const view = useId();
  const profile = useQuery({
    queryKey: ["account", view],
    queryFn: ({ signal }) => getDiscordProfile(csrfToken, signal),
    staleTime: 0,
    gcTime: 0,
  });
  useAuthenticationRecovery(profile.error);
  return (
    <>
      {profile.isPending ? (
        <output className={styles.notice}>ユーザー情報を読み込んでいます。</output>
      ) : profile.isError ? (
        <div className={styles.notice}>
          <p role="alert">ユーザー情報を取得できませんでした。</p>
          <button
            type="button"
            className={common.secondaryButton}
            disabled={profile.isFetching}
            onClick={() => void profile.refetch()}
          >
            再読み込み
          </button>
        </div>
      ) : (
        <>
          <LoginNames names={profile.data.names} />
          <div className={styles.verification}>
            <div className={styles.verified}>
              <AccountIcon kind="check" />
              <span>
                <span>ログイン時に</span>
                <span>サーバーへの参加を確認</span>
              </span>
            </div>
            <time dateTime={profile.data.guildVerifiedAt}>
              {formatCompletedDateTime(profile.data.guildVerifiedAt)}
            </time>
          </div>
        </>
      )}
      <details className={styles.disclosure}>
        <summary>
          <AccountIcon kind="right" />
          情報の使い方と保存期間
        </summary>
        <div>
          <p>
            議事録の表示名はサーバーのニックネームを優先します。未設定のときは、Discordの表示名、ユーザー名の順で使います。
          </p>
          <p>本人の識別にはDiscordのユーザーIDを使います。IDの値はこの画面に表示しません。</p>
          <p>
            名前の内訳は、本人のログイン中に限り最長90日間保存します。議事録に使う表示名とアイコンはログアウト後も残り、次のログイン時に更新されます。
          </p>
          <Link to="/privacy-policy" onClick={onClose}>
            プライバシーポリシー
          </Link>
        </div>
      </details>
    </>
  );
}
