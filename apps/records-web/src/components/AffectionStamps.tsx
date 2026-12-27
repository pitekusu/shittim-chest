import { Tabs } from "@base-ui/react/tabs";
import { useLayoutEffect, useRef, useState } from "react";

import type { DebateAffection, ParticipantAffectionChange, ParticipantSummary } from "../api/types";
import print from "../assets/affection-stamps.svg?no-inline";
import { memorialParticipants, PARTICIPANT_SLOTS } from "../lib/memorialParticipants";
import { opinionParagraphs } from "../lib/questionLead";
import { participantPortraits } from "../lib/victoryPortrait";
import common from "../styles/common.module.css";
import { AffectionHearts } from "./AffectionHearts";
import { PersonalSeal } from "./PersonalSeal";
import styles from "./AffectionStamps.module.css";

interface Entry {
  readonly change: ParticipantAffectionChange;
  readonly name: string;
}

function signed(value: number) {
  return value > 0 ? "+" + value : String(value);
}

function evaluation({ questionScore, appliedDelta }: ParticipantAffectionChange) {
  const rating = questionScore === null ? "未評価" : signed(questionScore) + "点";
  return `質問評価 ${rating}、実増減 ${signed(appliedDelta)}点`;
}

function Stamp({ change, name }: Entry) {
  const slot = change.participant;
  const autograph = name === memorialParticipants[slot].name;
  const limited = change.questionScore !== change.appliedDelta;
  return (
    <>
      {!autograph && <bdi className={styles.otherName}>{name}</bdi>}
      <span className={styles.stamp}>
        <span className={styles.edging} aria-hidden="true">
          <span className={styles.perforations}>
            <span className={styles.print}>
              <svg viewBox="0 0 120 124">
                <use href={print + "#portrait"} />
              </svg>
              <img src={participantPortraits[slot].url!} alt="" />
            </span>
          </span>
        </span>
        {autograph && (
          <span className={styles.plate}>
            <bdi className={styles.hand} data-person={slot}>
              {name}
            </bdi>
          </span>
        )}
        <span className={styles.postmark}>
          <svg className={styles.waves} viewBox="0 0 100 60" aria-hidden="true">
            <use href={print + "#waves"} />
          </svg>
          {change.appliedDelta > 0 && (
            <svg className={styles.ink} viewBox="0 0 120 120" aria-hidden="true">
              <use href={print + "#ink"} />
            </svg>
          )}
          <span className={styles.ring}>
            <svg className={styles.rim} viewBox="0 0 120 120" aria-hidden="true">
              <use href={print + "#ring"} />
              <use href={print + "#" + slot} />
            </svg>
            <PersonalSeal slot={slot} placement="postmark" />
            <span className={styles.label}>{limited ? "実増減" : "質問評価"}</span>
            <span className={styles.delta}>
              {signed(change.appliedDelta)}
              <span className={common.visuallyHidden}>点</span>
            </span>
          </span>
        </span>
      </span>
    </>
  );
}

function Score({ change, name, requesterName }: Entry & { readonly requesterName: string }) {
  return (
    <div className={styles.stats} data-change={Math.sign(change.appliedDelta)}>
      <span className={styles.numbers}>
        <span>
          <span className={styles.legend}>変更前 </span>
          <strong>{change.before}</strong>
        </span>
        <svg viewBox="0 0 24 20" aria-hidden="true">
          <path
            d="M2 10H21M14 3.5 21 10 14 16.5"
            stroke="currentColor"
            fill="none"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span>
          <span className={styles.legend}>変更後 </span>
          <strong>{change.after}</strong>
        </span>
      </span>
      <AffectionHearts
        className={styles.hearts}
        participantName={name}
        requesterName={requesterName}
        score={change.after}
        previousScore={change.before}
      />
    </div>
  );
}

function Reaction({ change }: { readonly change: ParticipantAffectionChange }) {
  const { appliedDelta, questionScore, reason, reasonStatus } = change;
  return (
    <div className={styles.reaction}>
      {questionScore !== null && questionScore !== appliedDelta && (
        <p className={styles.limit}>
          質問評価は{signed(questionScore)}点。
          <wbr />
          <span>
            {questionScore > 0
              ? `上限のため、増加は${appliedDelta}点になりました。`
              : `下限のため、減少は${Math.abs(appliedDelta)}点になりました。`}
          </span>
        </p>
      )}
      {reasonStatus === "available" && reason ? (
        opinionParagraphs(reason).map((body, i) => (
          <p key={i} className={styles.body}>
            {body}
          </p>
        ))
      ) : (
        <p className={styles.missing}>
          {reasonStatus === "unavailable"
            ? "感想を取得できませんでした。"
            : reasonStatus === "not_recorded"
              ? "この記録には感想が保存されていません。"
              : "感想は未取得です。オンラインで更新すると確認できます。"}
        </p>
      )}
    </div>
  );
}

function StampReader({
  entries,
  requesterName,
}: {
  readonly entries: readonly Entry[];
  readonly requesterName: string;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<"columns" | "horizontal" | "vertical">("columns");
  const [selected, setSelected] = useState(entries[0].change.participant);
  const long = entries.some(({ change }) => (change.reason?.length ?? 0) > 160);
  const seen = useRef(false);

  // 幅と文字の拡大率に合わせて、読む欄を一人分に切り替える。感想は二重に配置しない。
  useLayoutEffect(() => {
    const root = stage.current!;
    function measure() {
      const mode = getComputedStyle(root).getPropertyValue("--affection-tabs").trim();
      setLayout(mode === "horizontal" || mode === "vertical" ? mode : "columns");
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(measure);
    resize.observe(root);
    return () => resize.disconnect();
  }, [long]);

  useLayoutEffect(() => {
    const root = stage.current!;
    if (seen.current || !window.matchMedia || typeof IntersectionObserver === "undefined") return;
    const mark = root.querySelector("." + styles.postmark);
    if (!mark) return;
    const skip = window.matchMedia(
      "(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
    );
    if (
      skip.matches ||
      document.hidden ||
      mark.getBoundingClientRect().height > window.innerHeight - 64
    ) {
      seen.current = true;
      return;
    }
    // 500文字の感想でも、消印の見える位置を起点にする。
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (signal.aborted || !entry?.isIntersecting || entry.intersectionRatio < 0.65) return;
        observer.disconnect();
        if (document.hidden) return stop();
        seen.current = true;
        root.dataset.press = "first";
        document.addEventListener("keydown", stop, { signal });
      },
      { threshold: 0.65, rootMargin: "0px 0px -64px" },
    );
    const controller = new AbortController();
    const { signal } = controller;
    function stop() {
      seen.current = true;
      clear();
    }
    function clear() {
      controller.abort();
      observer.disconnect();
      delete root.dataset.press;
    }
    root.dataset.press = "waiting";
    observer.observe(mark);
    skip.addEventListener("change", stop, { signal });
    document.addEventListener("visibilitychange", stop, { signal });
    root.addEventListener("pointerdown", stop, { signal });
    root.addEventListener("focusin", stop, { signal });
    return clear;
  }, [layout]);

  return (
    <div ref={stage} className={styles.stage} data-long={long || undefined}>
      {layout !== "columns" ? (
        <Tabs.Root orientation={layout} value={selected} onValueChange={setSelected}>
          <Tabs.List activateOnFocus aria-label="感想を読む相手" className={styles.choices}>
            {entries.map(({ change, name }) => (
              <Tabs.Tab
                key={change.participant}
                value={change.participant}
                data-person={change.participant}
                className={styles.choice}
              >
                {layout === "vertical" ? (
                  <>
                    <bdi>{name}</bdi>
                    <strong>
                      {signed(change.appliedDelta)}
                      <span className={common.visuallyHidden}>点の実増減</span>
                    </strong>
                  </>
                ) : (
                  <Stamp change={change} name={name} />
                )}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {entries.map(({ change, name }) => (
            <Tabs.Panel
              key={change.participant}
              value={change.participant}
              className={styles.panel}
              keepMounted
              data-person={change.participant}
            >
              <h3>
                <bdi
                  className={
                    name === memorialParticipants[change.participant].name ? styles.hand : undefined
                  }
                  data-person={change.participant}
                >
                  {name}
                </bdi>
                から一言
              </h3>
              <Score name={name} change={change} requesterName={requesterName} />
              <Reaction change={change} />
            </Tabs.Panel>
          ))}
        </Tabs.Root>
      ) : (
        <div className={styles.columns}>
          {entries.map(({ change, name }) => (
            <article
              key={change.participant}
              data-person={change.participant}
              className={styles.entry}
            >
              <h3>
                <span className={common.visuallyHidden}>{name}</span>
                <span aria-hidden="true">
                  <Stamp change={change} name={name} />
                </span>
              </h3>
              <span className={common.visuallyHidden}>{evaluation(change)}</span>
              <Score name={name} change={change} requesterName={requesterName} />
              <h4 className={common.visuallyHidden}>{name}から一言</h4>
              <Reaction change={change} />
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

export function AffectionStamps({
  affection,
  participants,
  requesterName,
}: {
  readonly affection: DebateAffection;
  readonly participants: readonly ParticipantSummary[];
  readonly requesterName: string;
}) {
  const entries = PARTICIPANT_SLOTS.map((slot) => ({
    change: affection.participants.find((change) => change.participant === slot)!,
    name: participants.find((person) => person.slot === slot)!.displayName,
  }));
  if (affection.status === "unavailable") {
    return (
      <>
        <p>質問の評価を完了できなかったため、親愛度は変更されませんでした。</p>
        <div className={styles.unrated}>
          {entries.map(({ change, name }) => (
            <article data-person={change.participant} key={change.participant}>
              <h3>{name}</h3>
              <span>質問評価　未評価</span>
              <Score name={name} change={change} requesterName={requesterName} />
            </article>
          ))}
        </div>
      </>
    );
  }
  return <StampReader entries={entries} requesterName={requesterName} />;
}
