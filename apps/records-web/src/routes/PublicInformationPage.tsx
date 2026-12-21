import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";

import { ArchiveSeal, BookIndex } from "../components/Brand";
import { ThemeSwitch } from "../components/Layout";
import { DATA_DELETION_MAILTO, DATA_DELETION_SUBJECT, LEGAL_CONTACT_EMAIL } from "../legalContact";
import { setPublicPageMetadata } from "../lib/pageMetadata";
import book from "../styles/book.module.css";
import common from "../styles/common.module.css";
import styles from "../styles/public-information.module.css";
import type { Theme } from "../theme";

const pages = {
  privacy: {
    path: "/privacy-policy",
    title: "プライバシーポリシー",
    updated: "2026-12-19",
    description: "シッテムの箱の情報の取扱いと問い合わせ窓口。",
    intro:
      "シッテムの箱（運営：pitekusu）は、Discordを使う通常利用と、端末内のデモを提供しています。このポリシーはAndroidアプリと関連する議事録Webサービスでの情報の取扱いを説明します。",
  },
  deletion: {
    path: "/data-deletion",
    title: "データ削除の申請",
    updated: "2026-10-12",
    description: "シッテムの箱のデータ削除を、ログイン不要でメール申請できます。",
    intro:
      "シッテムの箱が管理する、ご本人に関するデータが対象です。ログインやアプリの再インストール、Discordサーバーへの参加は不要です。",
  },
} as const;

// 早見表と両ページの本文で、日数と「原則」「最長」を同じ単位で扱う。
const retention = {
  session: <span className={styles.term}>最長90日</span>,
  temporaryImage: <span className={styles.term}>原則1日</span>,
  backup: <span className={styles.term}>最長35日分</span>,
};

function ReferenceColumn({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const column = ref.current;
    if (!column || typeof ResizeObserver === "undefined") return;

    // 拡大や折り返しで末尾のリンクが隠れるときは、本文と一緒にスクロールする。
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(column).top);
      column.toggleAttribute(
        "data-fits",
        column.offsetHeight + 2 * gap <= document.documentElement.clientHeight,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return (
    <div ref={ref} className={styles.reference}>
      {children}
    </div>
  );
}

function PrivacyPolicy() {
  return (
    <>
      <div className={styles.article}>
        <section aria-labelledby="privacy-data">
          <h2 id="privacy-data" tabIndex={-1}>
            利用する
            <wbr />
            情報と目的
          </h2>
          <dl className={styles.items}>
            <div>
              <dt>本人の確認</dt>
              <dd>
                DiscordのユーザーID・ユーザー名・表示名・指定サーバーでのニックネーム・アイコン・サーバーへの参加状態を、本人の認証、利用資格の確認、依頼者の表示に利用します。
              </dd>
            </div>
            <div>
              <dt>議論の記録</dt>
              <dd>
                通常利用で送信した相談本文・添付画像、生成された議論・結果・親愛度などを、議論の作成、記録の保存・閲覧・共有に利用します。
              </dd>
            </div>
            <div>
              <dt>生徒ガチャ</dt>
              <dd>
                生徒ガチャで作成したカード画像と、獲得日時・レア度・キャラクターなどの情報を、ギャラリーでの閲覧に利用します。カード画像には入力した先生の名前が含まれます。
              </dd>
            </div>
            <div>
              <dt>通知</dt>
              <dd>
                通知を利用する場合は、通知先の端末識別情報・通知トークンを登録し、結果を知らせます。通知には依頼者の表示名や記録の識別情報が含まれます。
              </dd>
            </div>
            <div>
              <dt>お問い合わせ</dt>
              <dd>
                問い合わせ・削除申請のメールと返信先を、本人確認、対象の確認、対応結果の連絡に利用します。不具合対応と安全な運営のため、本文や認証情報を含めない処理記録も保存します。
              </dd>
            </div>
          </dl>
          <p>広告配信や広告目的の追跡は行わず、広告・アクセス解析SDKは導入していません。</p>
        </section>
        <section aria-labelledby="privacy-sharing">
          <h2 id="privacy-sharing" tabIndex={-1}>
            送信先と
            <wbr />
            閲覧範囲
          </h2>
          <p>
            通常の議論作成では、本文・画像をOpenAIへ送信してAIの処理を行い、Amazon Web
            Services（AWS）へ記録・画像などを保存します。相談内容・添付画像・結果は、指定Discordサーバーや当サービスの認可された利用者へ共有されます。ご自身や他の方の秘密、公開・共有したくない情報は入力しないでください。
          </p>
          <p>
            生徒ガチャのギャラリーでは、カード画像と獲得者の表示名・アイコンを、指定Discordサーバーへの参加が確認された認可済みの利用者が閲覧できます。
          </p>
          <p>
            議論の質問・依頼者の表示名・アイコンなどは、公開リンクのプレビュー画像にも含まれます。プレビューはログインなしで閲覧され、外部サイトにキャッシュされる場合があります。
          </p>
          <p>
            通知にはGoogle
            FirebaseのMessagingとInstallationsを利用し、問い合わせ窓口にはGmailを利用します。Google
            Playの更新確認も行います。外部事業者側での取扱いには各事業者の規約・ポリシーが適用されます。
          </p>
        </section>
        <section aria-labelledby="privacy-demo">
          <h2 id="privacy-demo" tabIndex={-1}>
            デモと
            <wbr />
            端末内の
            <wbr />
            データ
          </h2>
          <p>
            「デモで試す」の本文・選択画像・下書き・定型結果は、通常利用と分離した端末内の領域で扱います。デモの内容を本番のAI処理、Discord投稿、当サービスのサーバー保存へ送信しません。「デモを終了」または「デモを初期化」でデモの保存データを削除できます。
          </p>
          <p>
            Androidの通常利用では、ログイン情報、閲覧用の記録・画像、下書きなどを暗号化して保存します。ログアウトするとこれらの端末内データを削除します。ログアウトやアンインストールだけでは、投稿済みのサーバーデータは削除されません。
          </p>
        </section>
        <section aria-labelledby="privacy-retention">
          <h2 id="privacy-retention" tabIndex={-1}>
            保存期間と
            <wbr />
            削除
          </h2>
          <p>
            議論の記録・受理済み画像・利用者プロフィール・関連する統計には自動の保存期限を設けず、サービスの記録として保持します。削除を希望する場合は、
            <Link to={pages.deletion.path}>データ削除の申請</Link>からご連絡ください。
          </p>
          <p>
            認証セッションは{retention.session}で失効し、未受理の一時画像には
            {retention.temporaryImage}の保存期限があります。データベースの復旧用バックアップには
            {retention.backup}の履歴が含まれます。
          </p>
          <p>
            Web版では、ログイン時のユーザー名・表示名・サーバーのニックネームを、本人が「ユーザー情報」で確認できるよう、ログインごとに暗号化して保存します。名前の内訳を確認できるのは、ログアウトまたはセッションの期限までです。議事録の表示に使う名前とアイコンは、ログアウト後も利用者プロフィールに残ります。
          </p>
          <p>
            画像の過去の版、バックアップ、外部事業者の保存内容も確認対象とし、削除の対応範囲や残存期間は本人確認後にご案内します。即時の完全消去は保証しません。
          </p>
          <p>
            問い合わせ・申請メールは対応と確認に必要な期間保管し、不要になった内容は削除します。本文を含めない処理ログも、運営上必要な範囲で保存先の保持設定に従って保管します。
          </p>
          <p>
            認証・権限の確認、HTTPS通信、保存先のアクセス制限、端末内の暗号化により、情報の保護に努めます。内容を変更した場合は、このページの更新日を改めます。
          </p>
        </section>
      </div>
      <ReferenceColumn>
        <section aria-labelledby="privacy-summary">
          <h2 id="privacy-summary" tabIndex={-1}>
            データの
            <wbr />
            保存期間
          </h2>
          <dl className={styles.durations}>
            <div>
              <dt>議論の記録</dt>
              <dd>自動削除なし</dd>
            </div>
            <div>
              <dt>認証セッション</dt>
              <dd>{retention.session}</dd>
            </div>
            <div>
              <dt>未受理の一時画像</dt>
              <dd>{retention.temporaryImage}</dd>
            </div>
            <div>
              <dt>
                データベースの
                <wbr />
                バックアップ
              </dt>
              <dd>{retention.backup}</dd>
            </div>
          </dl>
          <a className={styles.more} href="#privacy-retention">
            保存期間と削除の詳細
          </a>
        </section>
        <section aria-labelledby="privacy-contact">
          <h2 id="privacy-contact" tabIndex={-1}>
            問い合わせ
            <wbr />
            窓口
          </h2>
          <p>運営　pitekusu</p>
          <p>
            プライバシーに関するお問い合わせは、
            <a href={`mailto:${LEGAL_CONTACT_EMAIL}`}>{LEGAL_CONTACT_EMAIL}</a>までお寄せください。
          </p>
          <Link className={styles.related} to={pages.deletion.path}>
            データ削除の申請へ
          </Link>
        </section>
      </ReferenceColumn>
    </>
  );
}

function DeletionRequest() {
  return (
    <section aria-labelledby="deletion-request">
      <h2 id="deletion-request" tabIndex={-1}>
        メールでの
        <wbr />
        申請
      </h2>
      <p id="deletion-send">
        メールアプリで内容を確認し、送信してください。<strong>開くだけでは申請されません。</strong>
      </p>
      <a
        className={styles.action}
        href={DATA_DELETION_MAILTO}
        aria-describedby="deletion-send deletion-caution"
      >
        <svg
          aria-hidden="true"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        >
          <rect x="2" y="4.6" width="20" height="14.8" rx="1.2" />
          <path d="M2.7 5.7 12 13l9.3-7.3" />
        </svg>
        <span>
          データ削除を
          <wbr />
          メールで申請
        </span>
      </a>
      <p id="deletion-caution">パスワード、認証コード、アクセストークンを送る必要はありません。</p>
      <h3>メールアプリが開かない場合</h3>
      <dl className={styles.address}>
        <div>
          <dt>宛先</dt>
          <dd>{LEGAL_CONTACT_EMAIL}</dd>
        </div>
        <div>
          <dt>件名</dt>
          <dd>{DATA_DELETION_SUBJECT}</dd>
        </div>
      </dl>
      <p>宛先と件名をコピーし、普段お使いのメールで送信してください。</p>
    </section>
  );
}

function DataDeletion() {
  return (
    <>
      <ReferenceColumn>
        <DeletionRequest />
      </ReferenceColumn>
      <div className={styles.article}>
        <section aria-labelledby="deletion-identification">
          <h2 id="deletion-identification" tabIndex={-1}>
            申請に
            <wbr />
            記入すること
          </h2>
          <dl className={styles.items}>
            <div>
              <dt>本人確認の情報</dt>
              <dd>利用時のDiscordユーザー名などを、わかる範囲でお書きください。</dd>
            </div>
            <div>
              <dt>削除したいもの</dt>
              <dd>当サービスのデータすべて、または削除したい投稿や画像などを指定してください。</dd>
            </div>
          </dl>
        </section>
        <section aria-labelledby="deletion-scope">
          <h2 id="deletion-scope" tabIndex={-1}>
            対象と
            <wbr />
            対応方法
          </h2>
          <p>
            ご連絡いただいたメールに返信し、必要な本人確認や対象の確認を行います。ログインできない場合も、まずはわかる範囲でご連絡ください。
          </p>
          <p>
            当サービスの利用者情報・セッション・通知登録、ご本人の投稿した議論・添付画像などが確認対象です。公開プレビュー画像と当サービスの配信キャッシュも対象に含めて確認します。
          </p>
          <p>
            本人確認後に運営が手動で削除へ対応し、対応内容・完了状況をメールでお知らせします。複数の利用者に関係する共有記録などは、対象と対応方法を確認してご案内します。確認後に対象と対応予定をお知らせし、速やかに対応します。
          </p>
          <p>
            Discord自体のアカウントを削除する手続きではありません。Discord上の投稿や外部事業者へ送信された情報についても、削除に必要な確認・手続きを行い、事業者側の残存期間や別途必要な手続きはご案内します。
          </p>
        </section>
        <section aria-labelledby="deletion-retained">
          <h2 id="deletion-retained" tabIndex={-1}>
            バックアップ
            <wbr />
            などに
            <wbr />
            残る情報
          </h2>
          <p>
            復旧用データベースのバックアップは{retention.backup}
            保持されます。画像の過去の版、外部事業者の保存内容などには、別途確認・削除の手続きが必要な場合があります。即時にすべての保存先から消えるとは限らないため、対応範囲と残存期間を個別にお知らせします。
          </p>
        </section>
        <section aria-labelledby="deletion-local">
          <h2 id="deletion-local" tabIndex={-1}>
            端末内の
            <wbr />
            データだけを
            <wbr />
            消す場合
          </h2>
          <p>
            Androidのデモはメニューの「デモを終了」または「デモを初期化」で削除できます。通常利用の端末内のログイン情報・閲覧用データ・下書きは、ログアウトで削除できます。これらの操作だけでは、運営側の投稿済み記録は削除されません。
          </p>
          <p>
            詳しい取扱いは<Link to={pages.privacy.path}>プライバシーポリシー</Link>
            をご確認ください。窓口の運営者はpitekusuです。
          </p>
        </section>
      </div>
    </>
  );
}

export default function PublicInformationPage({
  page,
  theme,
  onThemeToggle,
}: {
  readonly page: keyof typeof pages;
  readonly theme: Theme;
  readonly onThemeToggle: () => void;
}) {
  const { title, path, description, intro, updated } = pages[page];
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
          <nav className={styles.navigation} aria-label="利用者向けの案内">
            <Link to={pages.privacy.path} aria-current={page === "privacy" ? "page" : undefined}>
              {pages.privacy.title}
            </Link>
            <Link to={pages.deletion.path} aria-current={page === "deletion" ? "page" : undefined}>
              {pages.deletion.title}
            </Link>
          </nav>
        </header>
        <main className={common.japaneseProse} aria-labelledby="page-title">
          <div className={styles.opening}>
            <div className={styles.title}>
              <h1 ref={heading} id="page-title" className={common.japaneseHeading} tabIndex={-1}>
                {title}
              </h1>
              <p className={styles.updated}>
                更新日
                <time dateTime={updated}>
                  {new Date(updated).toLocaleDateString("ja-JP", {
                    dateStyle: "long",
                    timeZone: "Asia/Tokyo",
                  })}
                </time>
              </p>
            </div>
            <p className={styles.intro}>{intro}</p>
            {page === "privacy" && (
              <div className={styles.shortcuts}>
                <a href="#privacy-summary">保存期間の早見表</a>
                <a href="#privacy-contact">問い合わせ窓口</a>
              </div>
            )}
          </div>
          <div className={styles.columns}>
            {page === "privacy" ? <PrivacyPolicy /> : <DataDeletion />}
          </div>
        </main>
        <footer className={styles.footer}>
          <a href="#top">ページの先頭へ</a>
          <Link to="/">議事録へ戻る</Link>
        </footer>
      </div>
    </div>
  );
}
