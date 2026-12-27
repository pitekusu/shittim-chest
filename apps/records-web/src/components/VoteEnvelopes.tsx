import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";

import type { ParticipantSlot, ParticipantSummary, RecordDetailResponse } from "../api/types";
import wax from "../assets/memorial-wax.webp";
import { PARTICIPANT_SLOTS } from "../lib/memorialParticipants";
import { voteOutcome } from "../lib/voteOutcome";
import common from "../styles/common.module.css";
import { Portrait } from "./RecordMarks";
import { END_MS, VOTE_MS, useVotePlayback } from "./votePlayback";
import styles from "./VoteEnvelopes.module.css";

type Ballot = RecordDetailResponse["votes"][number];
type Scores = NonNullable<Ballot["assessments"]>;
type Name = (slot: ParticipantSlot) => string;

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
  return (
    <>
      <span className={styles.back} />
      <span className={styles.fold} data-fold="">
        <span className={styles.face} />
        <span className={styles.lining} />
        <img alt="" src={wax} width="288" height="288" data-wax="" />
      </span>
      <span className={styles.pocket}>
        <span className={styles.sides} />
        <span className={styles.base} />
        <span className={styles.sender}>
          <Portrait slot={vote.voter} />
          <span>
            <bdi>{name(vote.voter)}</bdi>
            <span>から</span>
          </span>
        </span>
      </span>
      <span className={styles.slip} data-stationery={vote.voter} data-slip="">
        <span className={styles.address}>
          <bdi data-address="">{name(vote.candidate)}</bdi>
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
  const { stage, slider, player, cue } = useVotePlayback(textOnly);
  const [picked, pick] = useState<number | null>(null);
  const [pointed, point] = useState<number | null>(null);
  const [origin, setOrigin] = useState<{
    button: HTMLButtonElement;
    top: number;
    index: number;
  } | null>(null);
  const firstControl = useRef<HTMLButtonElement>(null);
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
  const still = cue.phase === "static";
  const hot = cue.voter ?? pointed ?? picked;
  const description = (vote: Ballot) => name(vote.voter) + "が" + name(vote.candidate) + "に投票";
  const result = "勝者は" + name(winner) + "、" + count + "票。" + reason + decision + "。";
  const caption = voting
    ? cue.revealed
      ? description(voting)
      : name(voting.voter) + "の一票"
    : result;
  const replayLabel = playing
    ? "一時停止"
    : cue.phase === "paused"
      ? "続きから"
      : cue.phase === "ready"
        ? "開票する"
        : "もう一度";
  function select(index: number, event: MouseEvent<HTMLButtonElement>, fromReason = false) {
    if (picked === index && !fromReason) {
      finish();
      return;
    }
    const area = stage.current!;
    if (fromReason) {
      const rect = area.getBoundingClientRect();
      if (rect.top < 60 || rect.bottom > window.innerHeight - 64) {
        const button = event.currentTarget;
        setOrigin({ button, top: button.getBoundingClientRect().top, index });
        area.scrollIntoView({ block: "start", behavior: "instant" });
        firstControl.current?.focus({ preventScroll: true });
      }
    }
    pick(index);
    if (still || event.detail === 0) player.current?.seek();
    else player.current?.start(index);
  }
  function back() {
    if (!origin) return;
    player.current?.seek();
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
        if (e.currentTarget.matches(":focus-visible")) point(i);
      },
      onBlur: () => point(null),
    };
  }
  function finish() {
    pick(null);
    player.current?.seek();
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
          <fieldset className={styles.controls} aria-label="開票の操作">
            {still ? (
              <>
                <button
                  ref={firstControl}
                  type="button"
                  onClick={() => pick(picked === null ? 2 : (picked + 2) % 3)}
                >
                  前の票
                </button>
                <button type="button" onClick={finish}>
                  全票を見る
                </button>
                <button type="button" onClick={() => pick(((picked ?? -1) + 1) % 3)}>
                  次の票
                </button>
              </>
            ) : (
              <>
                <button
                  ref={firstControl}
                  type="button"
                  onClick={() => {
                    if (cue.phase !== "paused" && !playing) pick(null);
                    player.current?.toggle();
                  }}
                >
                  <svg
                    width="19"
                    height="19"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    fill="currentColor"
                  >
                    <path d={playing ? "M5 4h5v16H5zM14 4h5v16h-5z" : "M5 3v18l15-9Z"} />
                  </svg>
                  {replayLabel}
                </button>
                <button
                  type="button"
                  className={styles.skip}
                  aria-label="結果を見る"
                  onClick={finish}
                >
                  <svg
                    width="19"
                    height="19"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                  >
                    <path d="M5 5v14l10-7ZM18 4v16" />
                  </svg>
                </button>
              </>
            )}
            <input
              ref={slider}
              type="range"
              min={0}
              max={END_MS}
              step={10}
              defaultValue={END_MS}
              hidden={still}
              aria-label="開票の再生位置"
              aria-valuetext={caption}
              onPointerDown={() => player.current?.pause()}
              onInput={(e) => {
                pick(null);
                player.current?.seek(e.currentTarget.valueAsNumber);
              }}
              onKeyDown={(e) => {
                const steps: Record<string, number> = {
                  ArrowRight: 120,
                  ArrowUp: 120,
                  ArrowLeft: -120,
                  ArrowDown: -120,
                  PageUp: VOTE_MS,
                  PageDown: -VOTE_MS,
                };
                if (Object.hasOwn(steps, e.key)) {
                  e.preventDefault();
                  pick(null);
                  player.current?.seek(e.currentTarget.valueAsNumber + steps[e.key]);
                }
              }}
            />
            {!still && (
              <button
                type="button"
                aria-pressed={cue.slow}
                aria-label="ゆっくり、4分の1の速さ"
                onClick={() => player.current?.speed()}
              >
                ゆっくり
              </button>
            )}
          </fieldset>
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
                <span>
                  <bdi>{name(vote.voter)}</bdi> → <bdi>{name(vote.candidate)}</bdi>
                </span>
                <svg
                  aria-hidden="true"
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M4 4v6h6M4.8 9a8 8 0 1 1-.3 5.5" />
                </svg>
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
