import { Fragment } from "react";

import type { MemorialMemoryResponse } from "../api/types";
import { memorialParticipants } from "../lib/memorialParticipants";
import common from "../styles/memorial.module.css";
import "../styles/memorialFonts.generated.css";
import styles from "../styles/memorialStationery.module.css";

const issueDate = new Intl.DateTimeFormat("ja-JP-u-ca-japanese", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "long",
  day: "numeric",
});

interface StationeryProps {
  readonly memory: MemorialMemoryResponse;
  readonly requesterName: string;
}

// 過去の手紙は差出人の名前で結んでいることがある。末尾の独立した署名行だけを扱う。
function withoutClosing(text: string, name: string) {
  const end = text.trimEnd();
  const start = end.lastIndexOf("\n") + 1;
  const sender = end.slice(start).replace(/より$/u, "").trim();
  return sender === name ? end.slice(0, start).trimEnd() : text;
}

function Narrative({ memory }: Pick<StationeryProps, "memory">) {
  const name = memorialParticipants[memory.participant].name;
  const notice = memory.participant === "participant-c";
  const body = notice ? memory.narrative : withoutClosing(memory.narrative, name);
  // 2つの改行だけを段落にする。その他の改行・空白はそのまま表示し、コピー時にも保つ。
  const parts = body ? body.split(/(?<!\n)\n\n(?!\n)/u) : [];
  if (!notice) parts.push(memory.participant === "participant-a" ? name + "より" : name);
  return (
    <div className={styles.prose}>
      {parts.map((part, i) => {
        const signed = i === parts.length - 1 && (part === name || part === name + "より");
        return (
          <p key={i} className={signed ? styles.closing : undefined}>
            {part.split("\n").map((line, index) => (
              <Fragment key={index}>
                {index > 0 && "\n"}
                {line && <span>{line}</span>}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function Autograph() {
  const name = memorialParticipants["participant-c"].name;
  const characters = Array.from(name, (letter) => <span key={letter}>{letter}</span>);
  return (
    <span className={styles.autograph}>
      <span className={common.sr}>{name}</span>
      <span className={styles.name} aria-hidden="true">
        {characters}
      </span>
      <span className={styles.seal} aria-hidden="true">
        {characters}
      </span>
    </span>
  );
}

function Notice({ memory, requesterName }: StationeryProps) {
  return (
    <>
      <div className={styles.heading}>
        <span>シッテムの箱</span>
        <strong>
          親愛度達成
          <wbr />
          通知書
        </strong>
      </div>
      <div className={styles.frame}>
        <dl className={styles.fields}>
          <div>
            <dt>宛名</dt>
            <dd className={styles.recipient}>
              <bdi>{requesterName}</bdi>
              <span>殿</span>
            </dd>
          </div>
          <div>
            <dt>記録</dt>
            <dd>
              第<span>{memory.cycle}</span>回
            </dd>
          </div>
        </dl>
        <Narrative memory={memory} />
        <div className={styles.endorsement}>
          <time dateTime={memory.generatedAt} className={styles.calendar}>
            {issueDate.format(new Date(memory.generatedAt))}
          </time>
          <div className={styles.signed}>
            <span>差出人</span>
            <Autograph />
          </div>
        </div>
      </div>
    </>
  );
}

export function MemorialStationery({ memory, requesterName }: StationeryProps) {
  const isNotice = memory.participant === "participant-c";
  return (
    <div className={styles.sleeve}>
      <div
        className={isNotice ? styles.notice : styles.letter}
        data-stationery={memory.participant}
      >
        {isNotice ? (
          <Notice memory={memory} requesterName={requesterName} />
        ) : (
          <>
            <span className={styles.folds} aria-hidden="true" />
            <Narrative memory={memory} />
          </>
        )}
      </div>
    </div>
  );
}
