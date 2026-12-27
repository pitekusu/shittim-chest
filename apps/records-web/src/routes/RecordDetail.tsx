import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";

import { RecordsApiError } from "../api/http";
import { getRecord } from "../api/recordDetail";
import type { ParticipantSlot, RecordDetailResponse } from "../api/types";
import { AffectionStamps } from "../components/AffectionStamps";
import { OpinionRelay } from "../components/OpinionRelay";
import { PersonalSeal } from "../components/PersonalSeal";
import { RecordLoading } from "../components/RecordLoading";
import { RecordArrow } from "../components/RecordMarks";
import { Avatar } from "../components/Avatar";
import { ErrorPanel } from "../components/ErrorPanel";
import { RecordFollowUps } from "../components/RecordFollowUps";
import { RecordImages } from "../components/RecordImages";
import { RecordMarkdown } from "../components/RecordMarkdown";
import { VoteEnvelopes } from "../components/VoteEnvelopes";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { revisionDateParts } from "../lib/dateTime";
import { PARTICIPANT_SLOTS, speakerName } from "../lib/memorialParticipants";
import { setPageMetadata } from "../lib/pageMetadata";
import { routeMotionDelay } from "../lib/routePresentation";
import { voteOutcome } from "../lib/voteOutcome";
import commonStyles from "../styles/common.module.css";
import detailStyles from "../styles/detail.module.css";
import "../styles/memorialFonts.generated.css";
import routeStyles from "../styles/routeMotion.module.css";
import note from "../styles/winnerNote.module.css";
import { NotFoundPage } from "./NotFoundPage";

const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const JAPANESE_HEADING_CLASS = `${commonStyles.japaneseText} ${commonStyles.japaneseHeading}`;
const JAPANESE_PROSE_CLASS = `${commonStyles.japaneseText} ${commonStyles.japaneseProse}`;

function DetailNavigation({
  hasAffection,
  hasFollowUps,
}: {
  readonly hasAffection: boolean;
  readonly hasFollowUps: boolean;
}) {
  const [activeSection, setActiveSection] = useState("opinions-title");
  const navigationRef = useRef<HTMLElement>(null);
  const explicitJump = useRef<{ id: string; top: number } | null>(null);
  useEffect(() => {
    const nav = navigationRef.current;
    if (!nav) return;
    // A short last section may never reach the sticky navigation. A direct jump
    // owns the current mark until the reader scrolls away.
    const headings = Array.from(nav.querySelectorAll<HTMLAnchorElement>("a[href^='#']"), (a) =>
      document.getElementById(a.hash.slice(1)),
    ).filter((h): h is HTMLElement => !!h);
    let frame = 0;
    function detect() {
      frame = 0;
      const explicit = explicitJump.current;
      if (explicit) {
        if (Math.abs(window.scrollY - explicit.top) <= 2) {
          setActiveSection(explicit.id);
          return;
        }
        explicitJump.current = null;
      }
      const marker = Math.min(window.innerHeight * 0.36, 220);
      const end = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      const section =
        headings.findLast((h) => h.getBoundingClientRect().top <= marker) ?? headings[0];
      if (section) setActiveSection(end ? headings.at(-1)!.id : section.id);
    }
    function queue() {
      if (!frame) frame = requestAnimationFrame(detect);
    }
    queue();
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    return () => {
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", queue);
      cancelAnimationFrame(frame);
    };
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
            explicitJump.current = { id, top: window.scrollY };
            setActiveSection(id);
          }}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}

function BackToIndex() {
  return (
    <Link className={detailStyles.backLink} to="/">
      <RecordArrow back />
      記録一覧へ
    </Link>
  );
}

export default function RecordDetail(): React.JSX.Element {
  const { recordId = "" } = useParams();
  const retrying = useRef(false);
  const record = useQuery({
    queryKey: ["record", recordId],
    queryFn: ({ signal }) => getRecord(recordId, signal),
    enabled: RECORD_ID_PATTERN.test(recordId),
  });
  useAuthenticationRecovery(record.error);

  useEffect(() => {
    if (!retrying.current || record.isFetching) return;
    retrying.current = false;
    // Retry removes the button. Respect focus moved elsewhere while waiting.
    if (document.activeElement === document.body) {
      document.querySelector<HTMLElement>('main h1[tabindex="-1"]')?.focus();
    }
  }, [record.isFetching, record.dataUpdatedAt, record.errorUpdatedAt]);

  if (!RECORD_ID_PATTERN.test(recordId)) return <NotFoundPage />;
  if (record.isPending) {
    return (
      <>
        <h1 className={commonStyles.visuallyHidden}>議論の詳細</h1>
        <RecordLoading detail />
      </>
    );
  }
  if (record.isError) {
    const error = record.error instanceof RecordsApiError ? record.error : undefined;
    return (
      <div
        className={`${detailStyles.recordDocument} ${routeStyles.routeMotionItem}`}
        data-route-motion-ready=""
        data-route-motion-terminal=""
      >
        <BackToIndex />
        <ErrorPanel
          title="記録を開けませんでした"
          message={error?.message ?? "通信状態を確認してください。"}
          requestId={error?.requestId}
          onRetry={() => {
            retrying.current = true;
            void record.refetch();
          }}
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
  const participants = useMemo(
    () =>
      record.participants.map((person) => ({
        ...person,
        displayName: speakerName(person.slot, person.displayName),
      })),
    [record.participants],
  );
  const participant = (slot: ParticipantSlot) => participants.find((item) => item.slot === slot)!;
  const { count: winnerVotes, method: decisionMethod } = voteOutcome(record);
  const winner = participant(record.result.winner);

  const when = revisionDateParts(record.completedAt);
  return (
    <article className={detailStyles.recordDocument} data-route-motion-ready="">
      <header
        id="topic"
        className={`${detailStyles.recordHeader} ${routeStyles.routeMotionItem}`}
        style={routeMotionDelay(0)}
      >
        <div className={detailStyles.recordMeta}>
          <BackToIndex />
          <time className={detailStyles.dateline} dateTime={record.completedAt}>
            <span>{when.month}</span>
            <b>{when.day}</b> <span>{when.time}</span>
          </time>
          <span className={detailStyles.author}>
            <Avatar avatar={{ ...record.requester.avatar, alt: "" }} />
            <small>依頼者</small>
            <bdi>{record.requester.displayName}</bdi>
          </span>
        </div>
        <div className={detailStyles.topic}>
          <RecordMarkdown
            className={`${commonStyles.japaneseText} ${detailStyles.headline}`}
            question
          >
            {record.question}
          </RecordMarkdown>
          <aside
            className={detailStyles.resultSummary}
            aria-label="議論の結果"
            data-person={winner.slot}
          >
            <span className={detailStyles.resultName}>
              <small>勝者</small>
              <strong>{winner.displayName}</strong>
            </span>
            <span className={detailStyles.resultVotes}>
              <strong>{winnerVotes}</strong> / 3票
            </span>
            <span>{decisionMethod}</span>
          </aside>
        </div>
        <RecordImages
          key={record.recordId}
          recordId={record.recordId}
          attachments={record.attachments ?? []}
        />
      </header>
      <DetailNavigation hasAffection={!!record.affection} hasFollowUps={hasFollowUps} />
      <div className={detailStyles.chapters}>
        <section
          className={`${detailStyles.detailSection} ${routeStyles.routeMotionItem}`}
          style={routeMotionDelay(40)}
          aria-labelledby="opinions-title"
        >
          <h2 id="opinions-title" className={JAPANESE_HEADING_CLASS} tabIndex={-1}>
            3人の意見
          </h2>
          <OpinionRelay
            key={record.recordId}
            speakers={PARTICIPANT_SLOTS.map((slot) => ({
              slot,
              name: participant(slot).displayName,
              initial: record.initialOpinions.find((opinion) => opinion.participant === slot)!,
              final: record.finalProposals.find((proposal) => proposal.participant === slot)!,
            }))}
          />
        </section>
        {record.affection && (
          <section
            className={`${detailStyles.detailSection} ${routeStyles.routeMotionItem}`}
            style={routeMotionDelay(80)}
            aria-labelledby="affection-title"
          >
            <header className={detailStyles.affectionHeader}>
              <h2 id="affection-title" className={JAPANESE_HEADING_CLASS} tabIndex={-1}>
                親愛度の変化
              </h2>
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
            <AffectionStamps
              key={record.recordId}
              affection={record.affection}
              participants={participants}
              requesterName={record.requester.displayName}
            />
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
          <VoteEnvelopes key={record.recordId} participants={participants} record={record} />
        </section>
        <section
          className={`${detailStyles.detailSection} ${detailStyles.decisionSection} ${routeStyles.routeMotionItem}`}
          data-route-motion-terminal=""
          style={routeMotionDelay(record.affection ? 160 : 120)}
          aria-labelledby="decision-title"
        >
          <h2 id="decision-title" className={JAPANESE_HEADING_CLASS} tabIndex={-1}>
            最終決定
          </h2>
          <article
            className={note.sheet}
            data-stationery={winner.slot}
            aria-labelledby="decision-signature"
          >
            {record.winnerIllustration && (
              <WinnerIllustration
                key={record.recordId}
                recordId={record.recordId}
                image={record.winnerIllustration}
                alt={`${winner.displayName}が「${record.finalProposals.find((proposal) => proposal.participant === winner.slot)!.title}」を実行するイラスト`}
              />
            )}
            <div className={note.letter}>
              <div className={note.writing}>
                {record.finalDecision.victoryMessage && (
                  <blockquote className={JAPANESE_PROSE_CLASS}>
                    {record.finalDecision.victoryMessage}
                  </blockquote>
                )}
                <RecordMarkdown className={JAPANESE_PROSE_CLASS}>
                  {record.finalDecision.decision}
                </RecordMarkdown>
              </div>
              <h3 className={note.signature} id="decision-signature">
                <span>勝者</span> <bdi>{winner.displayName}</bdi>
                <PersonalSeal key={record.recordId} slot={winner.slot} placement="letter" />
              </h3>
            </div>
          </article>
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
        <footer className={detailStyles.endNavigation}>
          <Link to="/">
            <RecordArrow back />
            記録一覧に戻る
          </Link>
          <a
            href="#topic"
            onClick={(event) => {
              event.preventDefault();
              window.scrollTo({ top: 0, behavior: "instant" });
              document.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true });
            }}
          >
            議題に戻る
            <RecordArrow />
          </a>
        </footer>
      </div>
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
      className={note.illustration}
      data-portrait={image.height > image.width || undefined}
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
