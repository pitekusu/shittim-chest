import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { MomotalkImage, MomotalkMessage, MomotalkRoomResponse } from "../api/momotalk";
import { participantPortraits } from "../lib/victoryPortrait";
import common from "../styles/common.module.css";
import styles from "../styles/momotalk.module.css";
import { Avatar } from "./Avatar";

const IMAGE_MOODS = { happy: "楽しそう", neutral: "自然体", unhappy: "嫌そう" };
const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

const paths = {
  calendar: "M7 3v4m10-4v4M3 10h18M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2",
  chevron: "m6 9 6 6 6-6",
  check: "m5 12 4 4L19 6",
  back: "M20 12H4m7 7-7-7 7-7",
  next: "m9 6 6 6-6 6",
  pause: "M8 5v14m8-14v14",
  resume: "M6 4v16l13-8z",
  replay: "M4 10a8.2 8.2 0 1 1 1.2 7M4 4v6h6",
  skip: "M4 5v14l10-7zM19 5v14",
  up: "M12 20V4m-7 7 7-7 7 7",
  down: "M12 4v16m-7-7 7 7 7-7",
  expand: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  save: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  close: "m5 5 14 14M5 19 19 5",
};

export function TalkIcon({ name }: { readonly name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function usePlayback(messages: readonly MomotalkMessage[]) {
  const [completed, setCompleted] = useState(0);
  const [letters, setLetters] = useState(0);
  const [paused, setPaused] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
  const [reduced, setReduced] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onVisibility = () => setVisible(document.visibilityState !== "hidden");
    const onPreference = () => setReduced(preference.matches);
    document.addEventListener("visibilitychange", onVisibility);
    preference.addEventListener("change", onPreference);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      preference.removeEventListener("change", onPreference);
    };
  }, []);

  const current = messages[completed];
  const currentText = current?.text;
  const offsets = useMemo(
    () =>
      currentText === undefined
        ? []
        : Array.from(graphemes.segment(currentText), ({ index }) => index),
    [currentText],
  );
  useEffect(() => {
    if (paused || skipped || reduced || !visible || !current) return;
    const timeout = window.setTimeout(
      () => {
        if (letters < offsets.length) setLetters(letters + 1);
        else {
          setCompleted(completed + 1);
          setLetters(0);
        }
      },
      letters === 0 ? 700 : letters === offsets.length ? 600 : 35,
    );
    return () => window.clearTimeout(timeout);
  }, [completed, current, letters, paused, reduced, skipped, offsets.length, visible]);

  const shown = skipped || reduced ? messages.length : completed;
  return {
    shown,
    reducedMotion: reduced,
    paused,
    togglePause: () => setPaused((value) => !value),
    visibleEnd: offsets[letters] ?? currentText?.length ?? 0,
    done: shown >= messages.length,
    skip: () => setSkipped(true),
    replay: () => {
      setPaused(false);
      setCompleted(0);
      setLetters(0);
      setSkipped(false);
    },
  };
}

function ImageViewer({
  image,
  names,
  onClose,
  pointerEntry,
  reducedMotion,
}: {
  readonly pointerEntry: boolean;
  readonly reducedMotion: boolean;
  readonly image: MomotalkImage;
  readonly names: string;
  readonly onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [playbackOverride, setPlaybackOverride] = useState<boolean>();
  const playing = image.animated && (playbackOverride ?? !reducedMotion);
  const showPoster = image.animated && !playing;
  const playbackAction = playing ? "停止" : "再生";
  useEffect(() => {
    const element = dialog.current;
    const previousFocus = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={styles.imageDialog}
      data-pointer-entry={pointerEntry}
      data-animated={image.animated ? "" : undefined}
      aria-label="モモトークの画像"
      onCancel={onClose}
    >
      <div className={styles.imageActions}>
        <a className={styles.save} href={image.downloadUrl ?? undefined} rel="noreferrer">
          <TalkIcon name="save" />
          画像を保存
        </a>
        {image.animated && (
          <button
            type="button"
            aria-label={`アニメーションを${playbackAction}`}
            onClick={() => setPlaybackOverride(!playing)}
          >
            {playbackAction}
          </button>
        )}
        <button type="button" onClick={onClose} autoFocus>
          <TalkIcon name="close" />
          閉じる
        </button>
      </div>
      <img
        src={(showPoster ? image.thumbnailUrl : image.url) ?? undefined}
        onError={playing ? () => setPlaybackOverride(false) : undefined}
        alt={`${names}の自撮り（AI生成）`}
        referrerPolicy="no-referrer"
      />
    </dialog>
  );
}

function imagePeople(image: MomotalkImage, participants: MomotalkRoomResponse["participants"]) {
  return image.subjects.flatMap((subject) => {
    const participant = participants.find((person) => person.slot === subject.participant);
    return participant ? [{ participant, mood: subject.mood }] : [];
  });
}

type Speaker = MomotalkRoomResponse["participants"][number];

function Message({
  speaker,
  children,
  typing,
}: {
  readonly speaker: Speaker;
  readonly children: ReactNode;
  readonly typing?: boolean;
}) {
  return (
    <li className={styles.message} data-participant={speaker.slot} aria-hidden={typing}>
      <span className={styles.portrait} aria-hidden="true">
        <Avatar avatar={speaker.avatar} />
      </span>
      <div>
        <strong>{speaker.displayName}</strong>
        <p className={styles.bubble}>{children}</p>
      </div>
    </li>
  );
}

const CompletedMessages = memo(function CompletedMessages({
  messages,
  participants,
  shown,
}: {
  readonly messages: readonly MomotalkMessage[];
  readonly participants: MomotalkRoomResponse["participants"];
  readonly shown: number;
}) {
  return (
    <>
      {messages.slice(0, shown).map((message) => {
        const speaker = participants.find((item) => item.slot === message.participant);
        return speaker ? (
          <Message key={message.id} speaker={speaker}>
            {message.text}
          </Message>
        ) : null;
      })}
    </>
  );
});

function Photo({
  item,
  participants,
  onOpen,
}: {
  readonly item: MomotalkImage;
  readonly participants: MomotalkRoomResponse["participants"];
  readonly onOpen: (pointer: boolean) => void;
}) {
  const people = imagePeople(item, participants);
  if (!people.length) return null;
  const names = people.map(({ participant }) => participant.displayName).join("・");
  return (
    <li className={styles.photo}>
      <figure>
        <figcaption>この週の写真</figcaption>
        {item.state === "ready" && item.thumbnailUrl ? (
          <button
            className={styles.thumbnail}
            type="button"
            aria-haspopup="dialog"
            aria-label={`${names}の自撮り（AI生成） タップして拡大・保存`}
            onClick={(event) => onOpen(event.detail > 0)}
          >
            <img
              src={item.thumbnailUrl}
              alt={`${names}の自撮り（AI生成）`}
              referrerPolicy="no-referrer"
              loading="lazy"
              width={320}
              height={480}
            />
            <span>
              <TalkIcon name="expand" />
              拡大・保存
            </span>
          </button>
        ) : (
          <p>{item.state === "pending" ? "画像を準備しています" : "画像を生成できませんでした"}</p>
        )}
        <dl className={styles.imageSubjects}>
          {people.map(({ participant, mood }) => (
            <div key={participant.slot} data-participant={participant.slot}>
              <dt>{participant.displayName}</dt>
              <dd>{IMAGE_MOODS[mood]}</dd>
            </div>
          ))}
        </dl>
      </figure>
    </li>
  );
}

export function Conversation({
  data,
  onBack,
}: {
  readonly data: MomotalkRoomResponse;
  readonly onBack: () => void;
}) {
  const playback = usePlayback(data.messages);
  const transcript = useRef<HTMLElement>(null);
  const posts = useRef<HTMLOListElement>(null);
  const followsBottom = useRef(!playback.reducedMotion);
  const [jump, setJump] = useState<"up" | "down" | null>(null);
  const [viewer, setViewer] = useState<{ mood: MomotalkImage["mood"]; pointer: boolean } | null>(
    null,
  );
  const image = data.images.find((candidate) => candidate.mood === viewer?.mood);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const viewport = transcript.current;
    const list = posts.current;
    if (!viewport || !list || typeof ResizeObserver === "undefined") return;
    // Measure the rendered lines, including late fonts and the photo. Replaying
    // one more grapheme usually changes neither the line count nor the scroll.
    const observer = new ResizeObserver(() => {
      const end = viewport.scrollHeight - viewport.clientHeight;
      if (followsBottom.current) viewport.scrollTop = end;
      setJump(end <= 1 ? null : end - viewport.scrollTop < 2 ? "up" : "down");
    });
    observer.observe(viewport);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  function jumpTo(edge: "up" | "down") {
    const viewport = transcript.current;
    if (!viewport) return;
    followsBottom.current = edge === "down";
    viewport.scrollTop = followsBottom.current ? viewport.scrollHeight : 0;
    viewport.focus({ preventScroll: true });
  }

  const current = data.messages[playback.shown];
  const currentSpeaker = data.participants.find(
    (participant) => participant.slot === current?.participant,
  );
  const last = data.messages[playback.shown - 1];
  const ready = data.room.state === "ready";
  const leader = ready && data.participants.find((person) => person.slot === data.affectionLeader);
  const total = data.messages.length;

  return (
    <section
      className={styles.conversation}
      data-paused={playback.paused || undefined}
      aria-label={`${data.room.requester.displayName}についての会話`}
    >
      <header className={styles.roomHeader}>
        <button type="button" className={styles.back} aria-label="一覧へ戻る" onClick={onBack}>
          <TalkIcon name="back" />
        </button>
        <div className={styles.roomTitle}>
          <h2 ref={title} tabIndex={-1}>
            {data.room.requester.displayName}
          </h2>
          <p>この週の質問 {data.room.questionCount}回</p>
        </div>
        {ready && total > 0 && (
          <div className={styles.playbackBar} data-static={playback.reducedMotion || undefined}>
            {jump && (
              <button
                type="button"
                className={styles.jump}
                onClick={() => jumpTo(jump)}
                aria-label={jump === "up" ? "会話の冒頭へ" : "会話の続きへ"}
                title={jump === "up" ? "会話の冒頭へ" : "会話の続きへ"}
              >
                <TalkIcon name={jump} />
                <span>{jump === "up" ? "冒頭へ" : "続きへ"}</span>
              </button>
            )}
            <span className={styles.counter}>
              {playback.done ? (
                `発言 ${total}件`
              ) : (
                <>
                  <span>{playback.paused ? "一時停止中" : "再生中"}</span>
                  <span>
                    {playback.shown + 1} / {total}
                  </span>
                </>
              )}
            </span>
            {!playback.done && (
              <button
                type="button"
                onClick={playback.togglePause}
                aria-label={playback.paused ? "再生を続ける" : "一時停止"}
              >
                <TalkIcon name={playback.paused ? "resume" : "pause"} />
              </button>
            )}
            {!playback.reducedMotion && (
              <button
                type="button"
                className={styles.playbackAction}
                data-playing={!playback.done || undefined}
                onClick={() => {
                  if (playback.done) {
                    followsBottom.current = true;
                    playback.replay();
                  } else {
                    playback.skip();
                  }
                }}
              >
                <TalkIcon name={playback.done ? "replay" : "skip"} />
                {playback.done ? "もう一度再生" : "すべて表示"}
              </button>
            )}
          </div>
        )}
      </header>
      <div className={styles.scene}>
        {leader && (
          <img
            className={styles.leader}
            data-participant={leader.slot}
            src={participantPortraits[leader.slot].url ?? undefined}
            alt={`週の集計時に親愛度が最も高かった参加者　${leader.displayName}`}
            draggable={false}
          />
        )}
        <section
          ref={transcript}
          className={styles.transcript}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users scroll the transcript independently of the page.
          tabIndex={0}
          aria-label="会話本文"
          onScroll={() => {
            const element = transcript.current;
            if (!element) return;
            const end = element.scrollHeight - element.clientHeight;
            followsBottom.current = end - element.scrollTop < 2;
            setJump(end <= 1 ? null : followsBottom.current ? "up" : "down");
          }}
        >
          {!ready && (
            <output className={styles.empty}>
              {data.room.state === "preparing"
                ? "3人が話す準備をしています。完成するとここに届きます。"
                : "この週の会話を生成できませんでした。過去の週の会話は引き続き読めます。"}
            </output>
          )}
          <ol
            ref={posts}
            className={styles.messages}
            aria-label="チャットの発言"
            data-single-photo={data.images.length === 1 || undefined}
          >
            <CompletedMessages
              messages={data.messages}
              participants={data.participants}
              shown={playback.shown}
            />
            {!playback.done && current && currentSpeaker && (
              <Message speaker={currentSpeaker} typing>
                {playback.visibleEnd > 0 ? (
                  <>
                    <span className={styles.revealed}>
                      {current.text.slice(0, playback.visibleEnd)}
                    </span>
                    <span className={styles.unrevealed}>
                      {current.text.slice(playback.visibleEnd)}
                    </span>
                  </>
                ) : (
                  <span className={styles.typing}>
                    <i />
                    <i />
                    <i />
                  </span>
                )}
              </Message>
            )}
            {playback.done &&
              data.images.map((item) => (
                <Photo
                  key={item.mood}
                  item={item}
                  participants={data.participants}
                  onOpen={(pointer) => setViewer({ pointer, mood: item.mood })}
                />
              ))}
          </ol>
          {ready && (
            <p className={common.visuallyHidden} aria-live="polite" aria-atomic="true">
              {last
                ? `${data.participants.find((p) => p.slot === last.participant)?.displayName}: ${last.text}`
                : "会話の再生を開始しました"}
            </p>
          )}
        </section>
      </div>
      {viewer && image?.state === "ready" && (
        <ImageViewer
          image={image}
          names={imagePeople(image, data.participants)
            .map(({ participant }) => participant.displayName)
            .join("・")}
          pointerEntry={viewer.pointer}
          reducedMotion={playback.reducedMotion}
          onClose={() => setViewer(null)}
        />
      )}
    </section>
  );
}
