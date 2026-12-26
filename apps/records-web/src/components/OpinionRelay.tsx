import { useEffect, useRef, useState, type Ref, type RefObject } from "react";

import type { ParticipantSlot, RecordDetailResponse } from "../api/types";
import { opinionParagraphs, questionLead, questionTitleLimit } from "../lib/questionLead";
import common from "../styles/common.module.css";
import styles from "./OpinionRelay.module.css";
import { RecordMarkdown } from "./RecordMarkdown";
import { Portrait, RecordArrow } from "./RecordMarks";

interface Speaker {
  readonly slot: ParticipantSlot;
  readonly name: string;
  readonly initial: Pick<RecordDetailResponse["initialOpinions"][number], "summary" | "proposal">;
  readonly final: Pick<RecordDetailResponse["finalProposals"][number], "title" | "proposal">;
}

const phases = ["初回意見", "最終案"] as const;
const prose = `${common.japaneseText} ${common.japaneseProse}`;

function label(speakers: readonly Speaker[], index: number) {
  return speakers[Math.floor(index / 2)].name + "の" + phases[index % 2];
}

function Speech({ title, body }: { readonly title: string; readonly body: string }) {
  const lead = title.length <= questionTitleLimit ? title : questionLead(title);
  const rest = title.slice(lead?.length ?? 0).trimStart();
  return (
    <>
      {lead && <strong className={`${styles.lead} ${common.japaneseText}`}>{lead}</strong>}
      {rest &&
        opinionParagraphs(rest).map((text, index) => (
          <p key={index} className={prose}>
            {text}
          </p>
        ))}
      <RecordMarkdown className={prose} opinion>
        {body}
      </RecordMarkdown>
    </>
  );
}

// 同じ話者の初回意見と最終案を隣り合わせる。全文を通常の文書として保つ。
export function OpinionRelay({
  speakers,
  ref,
}: {
  readonly speakers: readonly Speaker[];
  readonly ref?: Ref<HTMLDivElement>;
}) {
  const script = useRef<HTMLDivElement>(null);
  return (
    <div className={styles.relay} ref={ref}>
      <ReadingGuide speakers={speakers} script={script} />
      <div ref={script} className={styles.script}>
        {speakers.flatMap((speaker, i) =>
          phases.map((phase, j) => {
            const name = label(speakers, i * 2 + j);
            return (
              <article
                key={speaker.slot + phase}
                className={styles.speech}
                data-person={speaker.slot}
                aria-label={name}
              >
                <h3 tabIndex={-1}>
                  {j === 0 && i > 0 && <Portrait slot={speaker.slot} />}
                  <span>
                    <b>{speaker.name}</b>の{phase}
                  </span>
                </h3>
                <Speech
                  title={j === 0 ? speaker.initial.summary : speaker.final.title}
                  body={j === 0 ? speaker.initial.proposal : speaker.final.proposal}
                />
              </article>
            );
          }),
        )}
      </div>
    </div>
  );
}

// スクロール中は案内だけを更新し、Markdown本文やフォーカスには触れない。
function ReadingGuide({
  speakers,
  script,
}: {
  readonly speakers: readonly Speaker[];
  readonly script: RefObject<HTMLDivElement | null>;
}) {
  const [current, setCurrent] = useState(0);
  const profile = useRef<HTMLElement>(null);
  const indexRef = useRef<HTMLElement>(null);
  const count = speakers.length * phases.length;
  const speaker = speakers[Math.floor(current / 2)];
  useEffect(() => {
    const rail = profile.current!;
    const text = script.current!;
    const indexNav = indexRef.current!;
    const speeches = Array.from(text.querySelectorAll<HTMLElement>(":scope > article"));
    const start = speeches[0].firstElementChild!;
    let frame = 0;
    let line = 0;
    let offsets: number[] = [];
    let active = -1;
    function update() {
      frame = 0;
      const box = text.getBoundingClientRect();
      if (!box.height || box.top > window.innerHeight || box.bottom < 0) return;
      const position = line - box.top;
      const index = Math.max(
        0,
        offsets.findLastIndex((y) => y <= position),
      );
      if (index !== active) {
        active = index;
        setCurrent(index);
      }
      const height = (offsets[index + 1] ?? box.height) - offsets[index];
      const portion = Math.max(0, Math.min(1, (position - offsets[index]) / height));
      rail.style.setProperty("--read", portion.toFixed(3));
    }
    function queue() {
      if (!frame) frame = requestAnimationFrame(update);
    }
    function measure() {
      text.style.setProperty("--speaker-height", rail.offsetHeight + "px");
      text.style.setProperty("--index-height", indexNav.offsetHeight + "px");
      const box = text.getBoundingClientRect();
      const guide = rail.getBoundingClientRect();
      if (guide.right > box.left) {
        // 本文の上に顔を置くときは、前の発言の末行が案内の下に隠れてから交代する。
        line = (parseFloat(getComputedStyle(rail).top) || 0) + guide.height;
        offsets = speeches.map((_, i) =>
          i === 0 ? 0 : speeches[i - 1].lastElementChild!.getBoundingClientRect().bottom - box.top,
        );
      } else {
        const top = parseFloat(getComputedStyle(start).scrollMarginTop) || 0;
        offsets = speeches.map((s) => s.offsetTop);
        // 横の案内は本文の上寄りで切り替える。短い発言を飛び越えないようにする。
        const shortest = Math.min(...speeches.map((s) => s.offsetHeight));
        line = top + Math.min(288, Math.max(0, window.innerHeight - top) * 0.32, shortest * 0.72);
      }
      queue();
    }
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(rail);
    observer?.observe(indexNav);
    observer?.observe(text);
    measure();
    window.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", queue);
      window.removeEventListener("resize", measure);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [script]);

  function jump(index: number) {
    const heading = script.current!.children[index].querySelector("h3")!;
    heading.scrollIntoView({ behavior: "instant", block: "start" });
    heading.focus({ preventScroll: true });
  }

  return (
    <>
      <nav ref={indexRef} className={styles.index} aria-label="発言を選ぶ">
        {speakers.map((person, i) => (
          <div key={person.slot} data-person={person.slot}>
            <strong>{person.name}</strong>
            {phases.map((phase, j) => {
              const index = 2 * i + j;
              return (
                <button
                  key={phase}
                  type="button"
                  aria-label={`${index + 1} ${phase}、${person.name}`}
                  aria-current={index === current ? "step" : undefined}
                  onClick={() => jump(index)}
                >
                  <span aria-hidden="true">{index + 1}</span>
                  {phase}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <section
        ref={profile}
        className={styles.profile}
        data-person={speaker.slot}
        aria-label="読んでいる発言"
      >
        <Portrait slot={speaker.slot} />
        <div className={styles.identity}>
          <small>{phases[current % 2]}</small>
          <strong>{speaker.name}</strong>
        </div>
        <span className={styles.position}>
          <b>{current + 1}</b> / {count}
        </span>
        <div className={styles.progress} aria-hidden="true">
          {speakers.flatMap(({ slot }, i) =>
            phases.map((phase, j) => (
              <span
                key={slot + phase}
                data-person={slot}
                data-state={
                  i * 2 + j < current ? "read" : i * 2 + j === current ? "reading" : "next"
                }
              />
            )),
          )}
        </div>
        <div className={styles.paging}>
          <button
            type="button"
            disabled={current === 0}
            onClick={() => jump(current - 1)}
            aria-label={current === 0 ? "前へ" : "前へ、" + label(speakers, current - 1)}
          >
            <RecordArrow back />
            <span>前へ</span>
          </button>
          <button
            type="button"
            disabled={current === count - 1}
            onClick={() => jump(current + 1)}
            aria-label={current === count - 1 ? "次へ" : "次へ、" + label(speakers, current + 1)}
          >
            <span>次へ</span>
            <RecordArrow />
          </button>
        </div>
      </section>
    </>
  );
}
