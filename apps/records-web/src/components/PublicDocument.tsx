import { type ReactNode, type Ref, useEffect, useRef } from "react";
import { Link } from "react-router-dom";

import {
  pages,
  type PublicPage,
  terms,
  privacy,
  deletion,
  retention,
  contact,
} from "../data/legalDocuments";
import { DATA_DELETION_MAILTO, DATA_DELETION_SUBJECT, LEGAL_CONTACT_EMAIL } from "../legalContact";
import common from "../styles/common.module.css";
import styles from "../styles/public-information.module.css";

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

function PrivacyReference() {
  return (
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
          {contact}までお寄せください。
        </p>
        <Link className={styles.related} to={pages.deletion.path}>
          データ削除の申請へ
        </Link>
      </section>
    </ReferenceColumn>
  );
}

export function PublicNavigation({ page }: { readonly page: PublicPage }) {
  return (
    <nav className={styles.navigation} aria-label="利用者向けの案内">
      {Object.values(pages).map(({ path, title }) => (
        <Link key={path} to={path} aria-current={pages[page].path === path ? "page" : undefined}>
          {title}
        </Link>
      ))}
    </nav>
  );
}

export function PublicDocument({
  page,
  heading,
}: {
  readonly page: PublicPage;
  readonly heading?: Ref<HTMLHeadingElement>;
}) {
  const { title, intro, updated } = pages[page];
  const sections = { terms, privacy, deletion }[page];
  return (
    <main className={common.japaneseProse} aria-labelledby="page-title">
      <div className={styles.opening}>
        <div className={styles.title}>
          <h1 ref={heading} id="page-title" className={common.japaneseHeading} tabIndex={-1}>
            {title}
          </h1>
          <p className={styles.updated}>
            {page === "terms" ? "制定日・最終改定日" : "更新日"}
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
        <details key={page} className={styles.contents}>
          <summary>目次</summary>
          <nav aria-label="目次">
            {page === "deletion" && <a href="#deletion-request">メールでの申請</a>}
            {sections.map(({ id, title: label }) => (
              <a key={id} href={`#${id}`}>
                {label}
              </a>
            ))}
            {page === "privacy" && <a href="#privacy-contact">問い合わせ窓口</a>}
          </nav>
        </details>
      </div>
      <div className={styles.columns}>
        {page === "deletion" && (
          <ReferenceColumn>
            <DeletionRequest />
          </ReferenceColumn>
        )}
        <div className={styles.article}>
          {sections.map(({ id, title: label, body }) => (
            <section key={id} aria-labelledby={id}>
              <h2 id={id} tabIndex={-1}>
                {label}
              </h2>
              {body}
            </section>
          ))}
        </div>
        {page === "privacy" && <PrivacyReference />}
        {page === "terms" && (
          <ReferenceColumn>
            <section aria-labelledby="terms-before">
              <h2 id="terms-before" tabIndex={-1}>
                投稿する前に
              </h2>
              <p>
                議題や添付画像はAIで処理し、他の利用者と共有します。議題の抜粋・表示名・アイコン・完了日は、ログインなしでリンクのプレビューから見えます。
              </p>
              <Link className={styles.more} to="/privacy-policy#privacy-sharing">
                誰が何を見られるか
              </Link>
              <a className={styles.more} href="#terms-contact">
                問い合わせ・違反の報告へ
              </a>
            </section>
          </ReferenceColumn>
        )}
      </div>
    </main>
  );
}
