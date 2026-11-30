import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";

import { RecordsApiError } from "../api/http";
import { getRecord } from "../api/recordDetail";
import type { ParticipantSlot, RecordDetailResponse } from "../api/types";
import { Avatar } from "../components/Avatar";
import { ErrorPanel } from "../components/ErrorPanel";
import { RecordFollowUps } from "../components/RecordFollowUps";
import { RecordImages } from "../components/RecordImages";
import { RecordMarkdown } from "../components/RecordMarkdown";
import { VoteGraph } from "../components/VoteGraph";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { formatCompletedDateTime } from "../lib/dateTime";
import { setPageMetadata } from "../lib/pageMetadata";
import { routeMotionDelay } from "../lib/routePresentation";
import commonStyles from "../styles/common.module.css";
import detailStyles from "../styles/detail.module.css";
import routeStyles from "../styles/routeMotion.module.css";
import { NotFoundPage } from "./NotFoundPage";

const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const JAPANESE_HEADING_CLASS = `${commonStyles.japaneseText} ${commonStyles.japaneseHeading}`;
const JAPANESE_PROSE_CLASS = `${commonStyles.japaneseText} ${commonStyles.japaneseProse}`;
const READABLE_JAPANESE_PROSE_CLASS = `${JAPANESE_PROSE_CLASS} ${commonStyles.readableMeasure}`;
const AFFECTION_HEART_COUNT = 10;

function DetailNavigation({
  hasAffection,
  hasFollowUps,
}: {
  readonly hasAffection: boolean;
  readonly hasFollowUps: boolean;
}) {
  const [activeSection, setActiveSection] = useState("opinions-title");
  const navigationRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!("IntersectionObserver" in window)) return;
    const links = navigationRef.current?.querySelectorAll<HTMLAnchorElement>("a[href^='#']");
    if (!links) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting);
        const first = visible.sort(
          (left, right) => left.boundingClientRect.top - right.boundingClientRect.top,
        )[0];
        if (first) setActiveSection(first.target.id);
      },
      { rootMargin: "-96px 0px -55% 0px" },
    );
    for (const link of links) {
      const heading = document.getElementById(link.hash.slice(1));
      if (heading) observer.observe(heading);
    }
    return () => observer.disconnect();
  }, [hasAffection, hasFollowUps]);
  const items = [
    { id: "opinions-title", label: "3人の意見" },
    ...(hasAffection ? [{ id: "affection-title", label: "親愛度" }] : []),
    { id: "votes-title", label: "投票" },
    { id: "decision-title", label: "最終決定" },
    ...(hasFollowUps ? [{ id: "followups", label: "更問" }] : []),
  ];
  return (
    <nav
      className={detailStyles.detailNavigation}
      aria-label="議論内ナビゲーション"
      ref={navigationRef}
    >
      {items.map(({ id, label }) => (
        <a
          href={`#${id}`}
          key={id}
          aria-current={activeSection === id ? "location" : undefined}
          onClick={(event) => {
            event.preventDefault();
            const heading = document.getElementById(id);
            heading?.scrollIntoView({ behavior: "instant", block: "start" });
            heading?.focus({ preventScroll: true });
            setActiveSection(id);
          }}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}

function AffectionHearts({
  participantName,
  requesterName,
  score,
}: {
  readonly participantName: string;
  readonly requesterName: string;
  readonly score: number;
}): React.JSX.Element {
  const filledHearts = Math.min(AFFECTION_HEART_COUNT, Math.max(0, Math.floor(score / 100)));
  return (
    <figure
      className={detailStyles.affectionHearts}
      aria-label={`${participantName}から${requesterName}への親愛度 ${score}点（1000点満点、ハート${AFFECTION_HEART_COUNT}個中${filledHearts}個）`}
    >
      {Array.from({ length: AFFECTION_HEART_COUNT }, (_, index) => {
        const filled = index < filledHearts;
        return (
          <svg
            key={index}
            className={`${detailStyles.affectionHeart} ${
              filled ? detailStyles.affectionHeartFilled : ""
            }`}
            data-filled={filled}
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d="M12 21 4.13 13.56A5.18 5.18 0 0 1 11.45 6.23L12 6.8l.55-.57a5.18 5.18 0 0 1 7.32 7.33Z" />
          </svg>
        );
      })}
    </figure>
  );
}

export default function RecordDetail(): React.JSX.Element {
  const { recordId = "" } = useParams();
  const record = useQuery({
    queryKey: ["record", recordId],
    queryFn: ({ signal }) => getRecord(recordId, signal),
    enabled: RECORD_ID_PATTERN.test(recordId),
  });
  useAuthenticationRecovery(record.error);

  if (!RECORD_ID_PATTERN.test(recordId)) return <NotFoundPage />;
  if (record.isPending) {
    return <p className={routeStyles.routeLoading}>議論の記録を開いています。</p>;
  }
  if (record.isError) {
    const error = record.error instanceof RecordsApiError ? record.error : undefined;
    return (
      <div
        className={routeStyles.routeMotionItem}
        data-route-motion-ready=""
        data-route-motion-terminal=""
      >
        <ErrorPanel
          title="記録を開けませんでした"
          message={error?.message ?? "通信状態を確認してください。"}
          requestId={error?.requestId}
          onRetry={() => void record.refetch()}
        />
      </div>
    );
  }

  return <RecordDocument record={record.data} />;
}

export function RecordDocument({
  record,
}: {
  readonly record: RecordDetailResponse;
}): React.JSX.Element {
  const { hash } = useLocation();
  const hasFollowUps = !!(record.parentRecordId || record.hasFollowUps || hash === "#followups");
  useEffect(() => {
    setPageMetadata(record);
    return () => setPageMetadata();
  }, [record]);
  const participant = (slot: ParticipantSlot) =>
    record.participants.find((item) => item.slot === slot)!;
  const count = (slot: ParticipantSlot) =>
    record.result.voteCounts.find((item) => item.participant === slot)?.count ?? 0;
  const winner = participant(record.result.winner);
  const decisionMethod = record.voting
    ? record.voting.decidedBy === "majority"
      ? "多数決"
      : record.voting.decidedBy === "composite_score"
        ? "総合評価"
        : "抽選"
    : record.result.tieBreakApplied
      ? "同票時の判定"
      : "多数決";

  return (
    <article className={detailStyles.recordDocument} data-route-motion-ready="">
      <header
        className={`${detailStyles.recordHeader} ${commonStyles.recordHeader} ${routeStyles.routeMotionItem}`}
        style={routeMotionDelay(0)}
      >
        <Link className={detailStyles.backLink} to="/">
          ← 記録一覧へ
        </Link>
        <div className={detailStyles.recordHero}>
          <div>
            <p className={commonStyles.eyebrow} lang="en">
              COMPLETED DEBATE
            </p>
            <RecordMarkdown className={commonStyles.japaneseText} question>
              {record.question}
            </RecordMarkdown>
            <RecordImages
              key={record.recordId}
              recordId={record.recordId}
              attachments={record.attachments ?? []}
            />
            <div className={detailStyles.recordMeta}>
              <Avatar avatar={record.requester.avatar} />
              <span>
                <small>依頼者</small>
                {record.requester.displayName}
              </span>
              <time dateTime={record.completedAt}>
                {formatCompletedDateTime(record.completedAt)}
              </time>
            </div>
          </div>
          <aside className={detailStyles.resultSummary} aria-label="議論の結果">
            <p className={commonStyles.eyebrow} lang="en">
              FINAL RESULT
            </p>
            <div>
              <Avatar avatar={winner.avatar} />
              <span>
                <small>勝者</small>
                <strong>{winner.displayName}</strong>
              </span>
            </div>
            <p className={detailStyles.resultVotes}>
              <strong>{count(record.result.winner)}</strong> / 3票
              <small>{decisionMethod}</small>
            </p>
            <a
              href="#decision-title"
              onClick={(event) => {
                event.preventDefault();
                const heading = document.getElementById("decision-title");
                heading?.scrollIntoView({ behavior: "instant", block: "start" });
                heading?.focus({ preventScroll: true });
              }}
            >
              最終決定を読む <span aria-hidden="true">↓</span>
            </a>
          </aside>
        </div>
      </header>
      <DetailNavigation
        hasAffection={record.affection !== null && record.affection !== undefined}
        hasFollowUps={hasFollowUps}
      />
      <section
        className={`${detailStyles.detailSection} ${routeStyles.routeMotionItem}`}
        style={routeMotionDelay(40)}
        aria-labelledby="opinions-title"
      >
        <h2 id="opinions-title" className={JAPANESE_HEADING_CLASS} tabIndex={-1}>
          3人の意見
        </h2>
        <div className={detailStyles.opinionGrid}>
          {record.participants.map((person) => {
            const initial = record.initialOpinions.find(
              (item) => item.participant === person.slot,
            )!;
            const final = record.finalProposals.find((item) => item.participant === person.slot)!;
            return (
              <article className={detailStyles.opinionCard} key={person.slot}>
                <header>
                  <Avatar avatar={person.avatar} />
                  <h3>{person.displayName}</h3>
                </header>
                <div>
                  <h4>初回意見</h4>
                  <strong className={commonStyles.japaneseText}>{initial.summary}</strong>
                  <RecordMarkdown className={JAPANESE_PROSE_CLASS}>
                    {initial.proposal}
                  </RecordMarkdown>
                </div>
                <div className={detailStyles.finalProposal}>
                  <h4>最終案</h4>
                  <strong className={commonStyles.japaneseText}>{final.title}</strong>
                  <RecordMarkdown className={JAPANESE_PROSE_CLASS}>{final.proposal}</RecordMarkdown>
                </div>
              </article>
            );
          })}
        </div>
      </section>
      {record.affection && (
        <section
          className={`${detailStyles.detailSection} ${detailStyles.affectionSection} ${routeStyles.routeMotionItem}`}
          style={routeMotionDelay(80)}
          aria-labelledby="affection-title"
        >
          <header className={detailStyles.affectionHeader}>
            <div>
              <p className={commonStyles.eyebrow} lang="en">
                AFFECTION UPDATE
              </p>
              <h2 id="affection-title" className={JAPANESE_HEADING_CLASS} tabIndex={-1}>
                親愛度の変化
              </h2>
            </div>
            <div className={detailStyles.affectionRequester}>
              <Avatar avatar={record.requester.avatar} />
              <span>
                <small>質問者</small>
                <strong className={commonStyles.japaneseText}>
                  {record.requester.displayName}
                </strong>
              </span>
            </div>
          </header>
          {record.affection.status === "unavailable" && (
            <p className={`${detailStyles.affectionUnavailable} ${JAPANESE_PROSE_CLASS}`}>
              質問の評価を完了できなかったため、親愛度は変更されませんでした。
            </p>
          )}
          <div className={detailStyles.affectionGrid}>
            {record.affection.participants.map((change) => {
              const person = participant(change.participant);
              const signedDelta =
                change.appliedDelta > 0 ? `+${change.appliedDelta}` : String(change.appliedDelta);
              const signedQuestionScore =
                change.questionScore === null
                  ? "未評価"
                  : change.questionScore > 0
                    ? `+${change.questionScore}`
                    : String(change.questionScore);
              return (
                <article
                  className={`${detailStyles.affectionCard} ${detailStyles[change.participant]}`}
                  key={change.participant}
                >
                  <header>
                    <Avatar avatar={person.avatar} />
                    <div>
                      <h3>{person.displayName}</h3>
                      <span>
                        質問評価 <strong>{signedQuestionScore}</strong>
                      </span>
                    </div>
                  </header>
                  <div className={detailStyles.affectionTransition}>
                    <span>
                      <small>変更前</small>
                      <strong>{change.before}</strong>
                    </span>
                    <span
                      className={
                        change.appliedDelta > 0
                          ? detailStyles.affectionPositive
                          : change.appliedDelta < 0
                            ? detailStyles.affectionNegative
                            : detailStyles.affectionNeutral
                      }
                      aria-label={`実増減 ${signedDelta}点`}
                    >
                      {signedDelta}
                    </span>
                    <span>
                      <small>変更後</small>
                      <strong>{change.after}</strong>
                    </span>
                  </div>
                  <AffectionHearts
                    participantName={person.displayName}
                    requesterName={record.requester.displayName}
                    score={change.after}
                  />
                  {record.affection?.status === "applied" && (
                    <>
                      {change.questionScore !== null &&
                        change.questionScore !== change.appliedDelta && (
                          <p
                            className={`${detailStyles.affectionLimitNote} ${JAPANESE_PROSE_CLASS}`}
                          >
                            {change.questionScore > 0
                              ? `上限のため、増加は${change.appliedDelta}点になりました。`
                              : `下限のため、減少は${Math.abs(change.appliedDelta)}点になりました。`}
                          </p>
                        )}
                      <div className={detailStyles.affectionReason}>
                        <h4 className={JAPANESE_HEADING_CLASS}>{person.displayName}から一言</h4>
                        <p className={JAPANESE_PROSE_CLASS}>
                          {change.reasonStatus === "available"
                            ? change.reason
                            : change.reasonStatus === "unavailable"
                              ? "感想を取得できませんでした。"
                              : change.reasonStatus === "not_recorded"
                                ? "この記録には感想が保存されていません。"
                                : "感想は未取得です。オンラインで更新すると確認できます。"}
                        </p>
                      </div>
                    </>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}
      <section
        className={`${detailStyles.detailSection} ${routeStyles.routeMotionItem}`}
        style={routeMotionDelay(record.affection ? 120 : 80)}
        aria-labelledby="votes-title"
      >
        <h2 id="votes-title" className={JAPANESE_HEADING_CLASS} tabIndex={-1}>
          投票
        </h2>
        <VoteGraph record={record} />
        <div className={detailStyles.voteList}>
          {record.votes.map((vote) => (
            <article key={vote.voter} className={detailStyles.voteCard}>
              <Avatar avatar={participant(vote.voter).avatar} />
              <div>
                <h3>
                  {participant(vote.voter).displayName} → {participant(vote.candidate).displayName}
                </h3>
                <p className={JAPANESE_PROSE_CLASS}>{vote.reason}</p>
                {vote.assessments && (
                  <details className={detailStyles.assessments}>
                    <summary>採点の内訳を見る</summary>
                    {vote.assessments.map((assessment) => (
                      <section
                        key={assessment.candidate}
                        aria-label={`${participant(vote.voter).displayName}による${participant(assessment.candidate).displayName}の採点`}
                      >
                        <h4>
                          {participant(assessment.candidate).displayName}：
                          {assessment.entertainment * 5 +
                            assessment.character * 5 +
                            assessment.originality * 4 +
                            assessment.responsiveness * 4 +
                            assessment.interaction * 2}{" "}
                          / 100点
                        </h4>
                        <dl>
                          <div>
                            <dt>面白さ・魅力</dt>
                            <dd>{assessment.entertainment} / 5</dd>
                          </div>
                          <div>
                            <dt>キャラクター性</dt>
                            <dd>{assessment.character} / 5</dd>
                          </div>
                          <div>
                            <dt>独創性</dt>
                            <dd>{assessment.originality} / 5</dd>
                          </div>
                          <div>
                            <dt>質問への応答</dt>
                            <dd>{assessment.responsiveness} / 5</dd>
                          </div>
                          <div>
                            <dt>議論への貢献</dt>
                            <dd>{assessment.interaction} / 5</dd>
                          </div>
                        </dl>
                        <p className={JAPANESE_PROSE_CLASS}>{assessment.reason}</p>
                      </section>
                    ))}
                  </details>
                )}
              </div>
            </article>
          ))}
        </div>
        {record.voting && (
          <p className={JAPANESE_PROSE_CLASS}>
            {record.voting.decidedBy === "majority"
              ? "3人の多数決で決定しました。"
              : record.voting.decidedBy === "composite_score"
                ? "同票のため、5項目の総合評価で決定しました。"
                : "得票数・総合評価が同じため、抽選で決定しました。"}
          </p>
        )}
        {!record.voting && record.result.tieBreakApplied && (
          <p className={`${detailStyles.tieNotice} ${JAPANESE_PROSE_CLASS}`}>
            同票のため、シッテムの箱の既定ルールで勝者を決定しました。
          </p>
        )}
      </section>
      <section
        className={`${detailStyles.detailSection} ${detailStyles.decisionSection} ${routeStyles.routeMotionItem}`}
        data-route-motion-terminal=""
        style={routeMotionDelay(record.affection ? 160 : 120)}
        aria-labelledby="decision-title"
      >
        <p className={commonStyles.eyebrow} lang="en">
          FINAL DECISION
        </p>
        <h2 id="decision-title" className={JAPANESE_HEADING_CLASS} tabIndex={-1}>
          最終決定
        </h2>
        <div className={detailStyles.winnerPanel}>
          <Avatar avatar={participant(record.result.winner).avatar} />
          <div>
            <small>勝者 {count(record.result.winner)}票</small>
            <h3>{participant(record.result.winner).displayName}</h3>
            {record.finalDecision.victoryMessage && (
              <blockquote className={READABLE_JAPANESE_PROSE_CLASS}>
                {record.finalDecision.victoryMessage}
              </blockquote>
            )}
          </div>
        </div>
        <RecordMarkdown className={`${detailStyles.decisionText} ${READABLE_JAPANESE_PROSE_CLASS}`}>
          {record.finalDecision.decision}
        </RecordMarkdown>
        {record.winnerIllustration && (
          <WinnerIllustration
            key={record.recordId}
            recordId={record.recordId}
            image={record.winnerIllustration}
            alt={`${winner.displayName}が「${record.finalProposals.find((proposal) => proposal.participant === winner.slot)!.title}」を実行するイラスト`}
          />
        )}
        <div className={detailStyles.decisionColumns}>
          <div>
            <h3>実行案</h3>
            <ul className={JAPANESE_PROSE_CLASS}>
              {record.finalDecision.actions.map((action) => (
                <li key={action}>{action}</li>
              ))}
            </ul>
          </div>
          <div>
            <h3>注意点</h3>
            <ul className={JAPANESE_PROSE_CLASS}>
              {record.finalDecision.caveats.map((caveat) => (
                <li key={caveat}>{caveat}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>
      {hasFollowUps && <RecordFollowUps record={record} />}
    </article>
  );
}

function WinnerIllustration({
  recordId,
  image,
  alt,
}: {
  readonly recordId: string;
  readonly image: NonNullable<RecordDetailResponse["winnerIllustration"]>;
  readonly alt: string;
}) {
  const [failed, setFailed] = useState(false);
  const renewed = useQuery({
    queryKey: ["record", recordId, "winnerIllustration", image.sha256],
    enabled: false,
    queryFn: async ({ signal }) => {
      const record = await getRecord(recordId, signal);
      if (record.recordId !== recordId || record.winnerIllustration?.sha256 !== image.sha256) {
        throw new Error("winner illustration changed");
      }
      return record.winnerIllustration;
    },
  });
  useAuthenticationRecovery(renewed.error);
  if (failed) {
    return (
      <div className={detailStyles.imageError}>
        <output>イラストを読み込めませんでした。</output>
        <button
          type="button"
          disabled={renewed.isFetching}
          onClick={async () => {
            if ((await renewed.refetch()).isSuccess) setFailed(false);
          }}
        >
          イラストを再読込
        </button>
      </div>
    );
  }
  return (
    <img
      className={detailStyles.winnerIllustration}
      src={renewed.data?.url ?? image.url}
      alt={alt}
      width={image.width}
      height={image.height}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
