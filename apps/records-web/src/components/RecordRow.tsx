import { useEffect, useRef, type MouseEvent } from "react";
import { Link } from "react-router-dom";

import type { RecordListItem } from "../api/types";
import { archiveLight } from "../hooks/useArchiveReading";
import type { ArchiveAction } from "../hooks/useRecordsArchive";
import { speakerName } from "../lib/memorialParticipants";
import { questionLead, questionTitleLimit } from "../lib/questionLead";
import { routeMotionDelay } from "../lib/routePresentation";
import commonStyles from "../styles/common.module.css";
import styles from "../styles/home.module.css";
import routeStyles from "../styles/routeMotion.module.css";
import { ArchiveSignature, HourMark } from "./ArchiveMarks";
import { Avatar } from "./Avatar";
import { QuestionWords } from "./QuestionWords";
import { Portrait, RecordArrow } from "./RecordMarks";

export function RecordRow({
  record,
  date,
  time,
  motionDelay,
  motionTerminal,
  appended,
  onAppendAnimationEnd,
  onOpen,
}: {
  readonly record: RecordListItem;
  readonly date: string;
  readonly time: string;
  readonly motionDelay: number;
  readonly motionTerminal: boolean;
  readonly appended: boolean;
  readonly onAppendAnimationEnd: (recordId: string) => void;
  readonly onOpen: (recordId: string, destinationRecordId: string, action: ArchiveAction) => void;
}) {
  const linkRef = useRef<HTMLAnchorElement>(null);
  const { parentRecordId, questionPreview } = record;
  const { period, shift } = archiveLight(time);
  const lead = questionPreview.length > questionTitleLimit && questionLead(questionPreview);
  const winner = record.participants.find(
    (participant) => participant.slot === record.result.winner,
  );
  useEffect(() => {
    if (!appended) return;
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      onAppendAnimationEnd(record.recordId);
      return;
    }
    const link = linkRef.current;
    if (!link) return;
    const consume = (event: Event) => {
      if (event.target === link) onAppendAnimationEnd(record.recordId);
    };
    link.addEventListener("animationend", consume);
    return () => link.removeEventListener("animationend", consume);
  }, [appended, onAppendAnimationEnd, record.recordId]);
  const rememberOrigin = (
    event: MouseEvent<HTMLAnchorElement>,
    destinationRecordId: string,
    action: ArchiveAction,
  ) => {
    if (
      !event.defaultPrevented &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      event.button === 0
    ) {
      onOpen(record.recordId, destinationRecordId, action);
    }
  };
  return (
    <article className={styles.row} data-period={period} data-shift={shift}>
      <Link
        className={`${styles.jump} ${routeStyles.routeMotionItem} ${appended ? routeStyles.routeMotionAppend : ""}`}
        to={`/records/${record.recordId}`}
        data-record-id={record.recordId}
        onClick={(event) => rememberOrigin(event, record.recordId, "record")}
        data-route-motion-terminal={motionTerminal ? "" : undefined}
        ref={linkRef}
        style={routeMotionDelay(motionDelay)}
      >
        <span className={styles.clock}>
          <HourMark period={period} />
          <time dateTime={record.completedAt}>
            <span className={commonStyles.visuallyHidden}>{date} </span>
            {time}
          </time>
        </span>
        <div className={styles.subject}>
          <div className={`${styles.preview} ${commonStyles.japaneseText}`}>
            <h3>
              <QuestionWords>{lead || questionPreview}</QuestionWords>
            </h3>
            {lead && <p>{questionPreview.slice(lead.length).trimStart()}</p>}
          </div>
          {parentRecordId || record.attachmentCount || record.result.tieBreakApplied ? (
            <span className={styles.flags}>
              {parentRecordId && <span>更問</span>}
              {!!record.attachmentCount && (
                <span className={styles.attachment}>
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 20 20"
                    width="18"
                    height="18"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <rect x="2" y="3" width="16" height="14" rx="1.5" />
                    <circle cx="7" cy="8" r="1.5" />
                    <path d="M3 16 8 11.5 11 14 15 9.5 18 13" />
                  </svg>
                  <span className={commonStyles.visuallyHidden}>画像</span>
                  <span>{record.attachmentCount}枚</span>
                </span>
              )}
              {record.result.tieBreakApplied && <span>既定ルール決着</span>}
            </span>
          ) : null}
        </div>
        <span className={styles.requester}>
          <Avatar avatar={{ ...record.requester.avatar, alt: "" }} />
          <span>
            <small>依頼者</small>
            <bdi>{record.requester.displayName}</bdi>
          </span>
        </span>
        {winner && (
          <span className={styles.winner}>
            <Portrait slot={winner.slot} />
            <span>
              <small>勝者</small>
              <ArchiveSignature
                slot={winner.slot}
                name={speakerName(winner.slot, winner.displayName)}
              />
            </span>
          </span>
        )}
        <span className={styles.action}>
          <span className={commonStyles.visuallyHidden}>記録を読む</span>
          <RecordArrow />
        </span>
      </Link>
      {(parentRecordId || record.hasFollowUps) && (
        <div className={styles.relations}>
          {parentRecordId && (
            <Link
              to={`/records/${parentRecordId}`}
              data-archive-action="parent"
              onClick={(event) => rememberOrigin(event, parentRecordId, "parent")}
            >
              <svg
                width="18"
                height="18"
                aria-hidden="true"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M15 14H8Q5 14 5 11V3m-3 3 3-3 3 3" />
              </svg>
              <span>元の議論へ</span>
              {record.parentQuestionPreview && (
                <span className={styles.parentPreview}>{record.parentQuestionPreview}</span>
              )}
            </Link>
          )}
          {record.hasFollowUps && (
            <Link
              to={`/records/${record.recordId}#followups`}
              data-archive-action="follow-ups"
              onClick={(event) => rememberOrigin(event, record.recordId, "follow-ups")}
            >
              <svg
                width="18"
                height="18"
                aria-hidden="true"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M5 3v8q0 3 3 3h8m-3-3 3 3-3 3" />
              </svg>
              更問を見る
            </Link>
          )}
        </div>
      )}
    </article>
  );
}
