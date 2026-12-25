import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { MomotalkImage, MomotalkMessage, MomotalkRoomResponse } from "../api/momotalk";
import { participantPortraits } from "../lib/victoryPortrait";
import common from "../styles/common.module.css";
import styles from "../styles/momotalk.module.css";
import { Heart, TalkIcon } from "./MomotalkIcons";
import { MomotalkText } from "./MomotalkText";
import { Avatar } from "./Avatar";

const IMAGE_MOODS = { happy: "楽しそう", neutral: "自然体", unhappy: "嫌そう" };
const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

function usePlayback(messages: readonly MomotalkMessage[]) {
  const [completed, setCompleted] = useState(0);
  const [letters, setLetters] = useState(0);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(() => document.visibilityState !== "hidden");
  const [reduced, setReduced] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  const [skipped, setSkipped] = useState(reduced);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onVisibility = () => setVisible(document.visibilityState !== "hidden");
    const onPreference = () => {
      setReduced(preference.matches);
      // Restoring motion must not restart a conversation the reader already sees in full.
      if (preference.matches) setSkipped(true);
    };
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
    playedToEnd: !skipped && !reduced && completed > 0 && completed === messages.length,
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
  text,
  visibleEnd,
}: {
  readonly speaker: Speaker;
  readonly text: string;
  readonly visibleEnd?: number;
}) {
  return (
    <li
      className={styles.message}
      data-participant={speaker.slot}
      aria-hidden={visibleEnd !== undefined}
    >
      <span className={styles.portrait} aria-hidden="true">
        <Avatar
          avatar={speaker.avatar}
          fallbackText={graphemes.segment(speaker.displayName.trim()).containing(0)?.segment}
        />
      </span>
      <strong>
        <bdi>{speaker.displayName}</bdi>
      </strong>
      <p className={styles.bubble} data-multiline={text.includes("\n") || undefined}>
        {visibleEnd === undefined ? (
          <span className={styles.line}>{text}</span>
        ) : visibleEnd > 0 ? (
          <MomotalkText text={text} end={visibleEnd} />
        ) : (
          <span className={styles.typing}>
            <i />
            <i />
            <i />
          </span>
        )}
      </p>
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
        return speaker ? <Message key={message.id} speaker={speaker} text={message.text} /> : null;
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
    <figure
      className={styles.photo}
      data-available={item.state === "ready" && Boolean(item.thumbnailUrl)}
    >
      <figcaption>この週の写真</figcaption>
      <span aria-hidden="true" className={styles.heartPrint}>
        <Heart />
        <Heart />
      </span>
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
  );
}

const risingHeart =
  "M23 45C15 39 9 34 9 27.7 9 19.6 18 18.1 23 24 28 18.1 37 19.6 37 27.7 37 34 31 39 23 45Z";

function AffectionLeader({
  person,
  celebrate,
}: {
  readonly person: Speaker;
  readonly celebrate: boolean;
}) {
  const [showHearts, setShowHearts] = useState(celebrate);
  return (
    <div className={styles.leader}>
      <span className={styles.leaderFace}>
        <img
          data-participant={person.slot}
          src={participantPortraits[person.slot].url ?? undefined}
          width="256"
          height="256"
          alt={`週の集計時に親愛度が最も高かった参加者　${person.displayName}`}
          draggable={false}
        />
        <Heart />
        {showHearts && celebrate && (
          <svg
            className={styles.echo}
            viewBox="0 0 44 48"
            width="44"
            height="48"
            aria-hidden="true"
            onAnimationEnd={() => setShowHearts(false)}
          >
            <path
              d={risingHeart}
              stroke="var(--rose)"
              strokeWidth="2"
              fill="none"
              strokeLinejoin="round"
            />
            <path d={risingHeart} fill="var(--rose)" />
          </svg>
        )}
      </span>
      <div aria-hidden="true">
        <span>この週の親愛度トップ</span>
        <strong>
          <bdi>{person.displayName}</bdi>
        </strong>
      </div>
    </div>
  );
}

export function Conversation({
  data,
  onBack,
  title,
  onPreview,
}: {
  readonly data: MomotalkRoomResponse;
  readonly onBack: () => void;
  readonly title: RefObject<HTMLHeadingElement | null>;
  readonly onPreview: (text: string) => void;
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
  const lastScroll = useRef(0);

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [title]);

  useLayoutEffect(() => {
    const viewport = transcript.current;
    const list = posts.current;
    if (!viewport || !list || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const end = viewport.scrollHeight - viewport.clientHeight;
      // Let the browser clamp to its fractional scroll limit.
      if (followsBottom.current) viewport.scrollTop = viewport.scrollHeight;
      lastScroll.current = viewport.scrollTop;
      setJump(end <= 1 ? null : end - viewport.scrollTop < 2 ? "up" : "down");
    };
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    observer.observe(list);
    // Place the final row before the first frame of the hearts, including on narrow screens.
    update();
    return () => observer.disconnect();
  }, [playback.done]);

  function jumpTo(edge: "up" | "down") {
    const viewport = transcript.current;
    if (!viewport) return;
    followsBottom.current = edge === "down";
    viewport.focus({ preventScroll: true });
    viewport.scrollTop = followsBottom.current ? viewport.scrollHeight : 0;
  }

  function toPhoto() {
    const button = posts.current?.querySelector<HTMLButtonElement>("figure button");
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  const current = data.messages[playback.shown];
  const currentSpeaker = data.participants.find((person) => person.slot === current?.participant);
  const last = data.messages[playback.shown - 1];
  const ready = data.room.state === "ready";
  const total = data.messages.length;
  const leader =
    ready &&
    playback.done &&
    data.participants.find((person) => person.slot === data.affectionLeader);
  const stamp = leader && <AffectionLeader person={leader} celebrate={playback.playedToEnd} />;
  // Keep the final row mounted if a later poll adds or updates a photo.
  const attachments = data.images.length ? data.images : leader ? [null] : [];
  const photoReady =
    playback.done && data.images.some((item) => item.state === "ready" && item.thumbnailUrl);
  useLayoutEffect(() => {
    onPreview(last?.text ?? "");
  }, [last?.text, onPreview]);

  return (
    <section
      className={styles.conversation}
      data-paused={playback.paused || undefined}
      aria-label={`${data.room.requester.displayName}についての会話`}
    >
      <header className={styles.roomHeader}>
        <button
          type="button"
          className={styles.back}
          aria-label="質問者一覧へ戻る"
          onClick={onBack}
        >
          <TalkIcon name="back" />
          <span>質問者一覧</span>
        </button>
        <div className={styles.roomTitle}>
          <h2 ref={title} tabIndex={-1} title={data.room.requester.displayName}>
            <bdi>{data.room.requester.displayName}</bdi>
          </h2>
          <p>
            質問 <span>{data.room.questionCount}回</span>
          </p>
        </div>
        {photoReady && (
          <button type="button" onClick={toPhoto} aria-label="写真へ" className={styles.toPhoto}>
            <TalkIcon name="image" />
            <span>写真へ</span>
          </button>
        )}
      </header>
      <section
        ref={transcript}
        className={styles.transcript}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users scroll the transcript independently of the page.
        tabIndex={0}
        aria-label="会話本文"
        onScroll={(event) => {
          const el = event.currentTarget;
          const end = el.scrollHeight - el.clientHeight;
          // A queued scroll event may arrive after the next line has increased scrollHeight.
          if (
            followsBottom.current &&
            el.scrollTop >= lastScroll.current - 1 &&
            end - el.scrollTop >= 2
          )
            el.scrollTop = el.scrollHeight;
          followsBottom.current = end - el.scrollTop < 2;
          lastScroll.current = el.scrollTop;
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
        <ol ref={posts} className={styles.messages} aria-label="チャットの発言">
          <CompletedMessages
            messages={data.messages}
            participants={data.participants}
            shown={playback.shown}
          />
          {!playback.done && current && currentSpeaker && (
            <Message
              speaker={currentSpeaker}
              text={current.text}
              visibleEnd={playback.visibleEnd}
            />
          )}
          {playback.done &&
            attachments.map((item, index) => {
              const final = index === attachments.length - 1;
              return (
                <li className={styles.attached} key={final ? "final" : item?.mood}>
                  {item && (
                    <Photo
                      item={item}
                      participants={data.participants}
                      onOpen={(pointer) => setViewer({ pointer, mood: item.mood })}
                    />
                  )}
                  {final && stamp}
                </li>
              );
            })}
        </ol>
        {ready && (
          <p className={common.visuallyHidden} aria-live="polite" aria-atomic="true">
            {last
              ? `${data.participants.find((p) => p.slot === last.participant)?.displayName}、${last.text}`
              : "会話の再生を開始しました"}
          </p>
        )}
      </section>
      {ready && total > 0 && (
        <div className={styles.playbackBar}>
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
          {jump && (
            <button
              className={styles.jump}
              type="button"
              aria-label={jump === "up" ? "会話の冒頭へ" : "会話の末尾へ"}
              title={jump === "up" ? "冒頭へ" : "末尾へ"}
              onClick={() => jumpTo(jump)}
            >
              <TalkIcon name={jump} />
              <span>{jump === "up" ? "冒頭へ" : "末尾へ"}</span>
            </button>
          )}
          {!playback.done && (
            <button
              type="button"
              onClick={playback.togglePause}
              className={styles.pause}
              aria-label={playback.paused ? "再生を再開" : "一時停止"}
            >
              <TalkIcon name={playback.paused ? "resume" : "pause"} />
              <span>{playback.paused ? "再生を再開" : "一時停止"}</span>
              <span aria-hidden="true" className={styles.shortPause}>
                {playback.paused ? "再開" : "停止"}
              </span>
            </button>
          )}
          {!playback.reducedMotion && (
            <button
              type="button"
              className={styles.playbackAction}
              onClick={() => {
                if (playback.done) {
                  followsBottom.current = true;
                  playback.replay();
                } else playback.skip();
              }}
            >
              <TalkIcon name={playback.done ? "replay" : "skip"} />
              {playback.done ? "もう一度再生" : "すべて表示"}
            </button>
          )}
        </div>
      )}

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
