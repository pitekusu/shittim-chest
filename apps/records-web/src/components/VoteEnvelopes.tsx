import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";

import type { ParticipantSlot, ParticipantSummary, RecordDetailResponse } from "../api/types";
import { memorialParticipants, PARTICIPANT_SLOTS } from "../lib/memorialParticipants";
import { voteOutcome } from "../lib/voteOutcome";
import common from "../styles/common.module.css";
import { PersonalSeal } from "./PersonalSeal";
import { Portrait } from "./RecordMarks";
import { useVotePlayback } from "./votePlayback";
import styles from "./VoteEnvelopes.module.css";

type Ballot = RecordDetailResponse["votes"][number];
type Scores = NonNullable<Ballot["assessments"]>;
type Name = (slot: ParticipantSlot) => string;

// 宛名だけに使う呼び方。敬称はひと回り小さく書く。
const addresses: Record<ParticipantSlot, Partial<Record<ParticipantSlot, [string, string]>>> = {
  "participant-a": {
    "participant-b": ["プラナ", "ちゃん"],
    "participant-c": ["シンゾー", "ちゃん"],
  },
  "participant-b": {
    "participant-a": ["アロナ", "先輩"],
    "participant-c": ["安倍", "先生"],
  },
  "participant-c": {
    "participant-a": ["アロナ", "先輩"],
    "participant-b": ["プラナ", "先輩"],
  },
};

const criteria = [
  ["entertainment", "面白さ・魅力", 5],
  ["character", "キャラクター性", 5],
  ["originality", "独創性", 4],
  ["responsiveness", "質問への応答", 4],
  ["interaction", "議論への貢献", 2],
] as const;
const prose = common.japaneseText + " " + common.japaneseProse;

function Assessments({
  scores,
  name,
  voter,
}: {
  readonly scores: Scores;
  readonly name: Name;
  readonly voter: string;
}) {
  return (
    <details className={styles.scores}>
      <summary>採点の内訳を見る</summary>
      <table aria-label={voter + "による採点（各5点満点）"}>
        <thead>
          <tr>
            <th scope="col">評価項目</th>
            {scores.map((item) => (
              <th key={item.candidate} scope="col">
                {name(item.candidate)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {criteria.map(([id, label]) => (
            <tr key={id}>
              <th scope="row">{label}</th>
              {scores.map((item) => (
                <td key={item.candidate}>{item[id]} / 5</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {scores.map((item) => (
        <section
          key={item.candidate}
          aria-label={voter + "による" + name(item.candidate) + "の採点"}
        >
          <h4>
            {name(item.candidate)}：
            {criteria.reduce((sum, [id, , weight]) => sum + item[id] * weight, 0)} / 100点
          </h4>
          <p className={prose}>{item.reason}</p>
        </section>
      ))}
    </details>
  );
}

function Envelope({ vote, name }: { readonly vote: Ballot; readonly name: Name }) {
  const { voter, candidate } = vote;
  const address =
    name(voter) === memorialParticipants[voter].name &&
    name(candidate) === memorialParticipants[candidate].name
      ? addresses[voter][candidate]
      : undefined;
  const [recipient, honorific] = address ?? [name(candidate), ""];
  return (
    <>
      <span className={styles.back} />
      <span className={styles.fold} data-fold="">
        <span className={styles.face} />
        <span className={styles.lining} />
      </span>
      <span className={styles.pocket}>
        <span className={styles.sides} />
        <span className={styles.base} />
        <span className={styles.sender}>
          <Portrait slot={voter} />
          <span>
            <bdi>{name(voter)}</bdi>
            <span>から</span>
          </span>
        </span>
      </span>
      <PersonalSeal slot={voter} placement="envelope" />
      <span className={styles.track}>
        <span className={styles.slip} data-stationery={voter} data-slip="">
          <span className={styles.address}>
            <bdi data-address="" data-length={Array.from(recipient + honorific).length}>
              {recipient}
              {honorific && <span>{honorific}</span>}
            </bdi>
          </span>
        </span>
      </span>
      <span className={common.visuallyHidden}>に一票</span>
    </>
  );
}

export function VoteEnvelopes({
  participants,
  record,
}: {
  readonly participants: readonly ParticipantSummary[];
  readonly record: RecordDetailResponse;
}) {
  // 保存名が縦書きの便箋に収まらない場合も、名前を省略せずに横組みで見せる。
  const textOnly = participants.some((p) => Array.from(p.displayName).length > 4);
  const { stage, finish, cue } = useVotePlayback(textOnly);
  const reasonId = useId();
  const [picked, pick] = useState<number | null>(null);
  const [pointed, point] = useState<number | null>(null);
  const [origin, setOrigin] = useState<{
    button: HTMLButtonElement;
    top: number;
    index: number;
  } | null>(null);
  const returning = useRef<typeof origin>(null);
  useLayoutEffect(() => {
    if (!returning.current) return;
    const { button, top } = returning.current;
    returning.current = null;
    // 戻るボタンの除去や採点の開閉で本文が動いても、元の投票理由へ戻す。
    window.scrollBy({ top: button.getBoundingClientRect().top - top, behavior: "instant" });
    button.focus({ preventScroll: true });
  }, [origin]);
  const name: Name = (slot) => participants.find((p) => p.slot === slot)!.displayName;
  const votes = PARTICIPANT_SLOTS.map((slot) => record.votes.find((v) => v.voter === slot)!);
  const { winner, count, reason, decision } = voteOutcome(record);
  const voting = cue.voter === null ? null : votes[cue.voter];
  const playing = cue.phase === "playing";
  const hot = cue.voter ?? pointed ?? picked;
  const description = (vote: Ballot) => name(vote.voter) + "が" + name(vote.candidate) + "に投票";
  function select(index: number, event: MouseEvent<HTMLButtonElement>, fromReason = false) {
    finish();
    pick(picked === index && !fromReason ? null : index);
    const area = stage.current!;
    if (fromReason) {
      const rect = area.getBoundingClientRect();
      if (rect.top < 60 || rect.bottom > window.innerHeight - 64) {
        const button = event.currentTarget;
        setOrigin({ button, top: button.getBoundingClientRect().top, index });
        area.scrollIntoView({ block: "start", behavior: "instant" });
        area
          .querySelector<HTMLButtonElement>(`[data-voter="${votes[index].voter}"]`)
          ?.focus({ preventScroll: true });
      }
    }
  }
  function back() {
    if (!origin) return;
    returning.current = origin;
    setOrigin(null);
  }
  function interaction(i: number) {
    return {
      "aria-pressed": picked === i,
      onPointerEnter: (e: React.PointerEvent<HTMLButtonElement>) => {
        if (e.pointerType === "mouse") point(i);
      },
      onPointerLeave: () => point(null),
      onFocus: (e: React.FocusEvent<HTMLButtonElement>) => {
        if (e.currentTarget.matches(":focus-visible")) {
          finish();
          point(i);
        }
      },
      onBlur: () => point(null),
    };
  }
  return (
    <div className={styles.ballots} data-long={textOnly || undefined}>
      <figure
        className={styles.stage}
        ref={stage}
        data-testid="vote-envelopes"
        aria-label="3人の投票"
        data-phase={cue.phase}
      >
        <div className={styles.mail}>
          {votes.map((vote, i) => (
            <button
              key={vote.voter}
              type="button"
              className={styles.envelope}
              aria-describedby={textOnly ? undefined : reasonId + vote.voter}
              data-voter={vote.voter}
              data-person={vote.voter}
              {...interaction(i)}
              data-current={hot === i || undefined}
              onClick={(e) => select(i, e)}
            >
              {textOnly ? (
                <>
                  <Portrait slot={vote.voter} />
                  <span>
                    <bdi>{name(vote.voter)}</bdi> → <bdi>{name(vote.candidate)}</bdi>
                  </span>
                </>
              ) : (
                <Envelope vote={vote} name={name} />
              )}
            </button>
          ))}
        </div>
        <figcaption>
          <output
            className={styles.caption}
            data-verdict=""
            aria-live={playing ? "off" : "polite"}
            aria-atomic="true"
          >
            <span className={styles.result} data-hidden={!!voting || undefined}>
              {picked !== null && (
                <span className={common.visuallyHidden}>{description(votes[picked])}。</span>
              )}
              <span className={styles.impression} data-imprint="">
                <span>勝者</span> <bdi>{name(winner)}</bdi>
              </span>{" "}
              <span className={styles.outcome} data-count="">
                <strong>{count}票</strong> {reason}
                <wbr />
                {decision}
              </span>
            </span>
            {voting && (
              <span className={styles.current}>
                <span>{(cue.voter ?? 0) + 1} / 3</span>
                <strong>
                  {name(voting.voter)}
                  {cue.revealed ? " → " + name(voting.candidate) : "の一票"}
                </strong>
              </span>
            )}
          </output>
          {origin && (
            <button className={styles.backLink} type="button" onClick={back}>
              {name(votes[origin.index].voter)}の投票理由に戻る
            </button>
          )}
        </figcaption>
      </figure>
      <div className={styles.reasons}>
        {votes.map((vote, i) => (
          <article
            key={vote.voter}
            className={styles.reason}
            data-person={vote.voter}
            data-current={hot === i || undefined}
          >
            <h3>
              <button type="button" {...interaction(i)} onClick={(e) => select(i, e, true)}>
                <Portrait slot={vote.voter} />
                <span id={reasonId + vote.voter}>
                  <bdi>{name(vote.voter)}</bdi> → <bdi>{name(vote.candidate)}</bdi>
                </span>
              </button>
            </h3>
            <p className={prose}>{vote.reason}</p>
            {vote.assessments && (
              <Assessments scores={vote.assessments} name={name} voter={name(vote.voter)} />
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
