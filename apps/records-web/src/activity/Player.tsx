import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Icon, IconButton } from "../arona/Icon";
import seal from "../assets/shittim-s/seal-navy.svg";
import { play, setCaptions, setSound } from "../video/playback";
import { type ConnectionStatus, type Party } from "./connection";
import { type Action, catchUpMs, correction, formatTime, targetMs } from "./sync";

export const channel = "アロプラ安倍ちゃんねる";

export const denialMessages = {
  auth: "Discordの認証が完了しませんでした。もう一度接続し、確認画面が出たら許可してください。",
  voice: "一緒に見る人と同じボイスチャンネルに参加してください。",
  denied: "この視聴に参加できません。指定サーバーで開き直してください。",
};

export function Notice({
  message,
  retry = false,
}: {
  readonly message: string;
  readonly retry?: boolean;
}) {
  return (
    <main className="notice">
      <img src={seal} width="58" height="58" alt="" />
      <h1>{channel}</h1>
      <p role={retry ? "alert" : "status"}>{message}</p>
      {retry && (
        <button type="button" className="primary" onClick={() => location.reload()}>
          もう一度接続
        </button>
      )}
    </main>
  );
}

export function Player({ party }: { readonly party: Party }) {
  const { episode, clock } = party;
  const video = useRef<HTMLVideoElement>(null);
  const screen = useRef<HTMLElement>(null);
  const seekTiming = useRef({ started: 0, finished: -Infinity, duration: 0 });
  const hide = useRef(0);
  const [state, setState] = useState(party.current);
  const [status, setStatus] = useState<ConnectionStatus>("online");
  const [visible, setVisible] = useState(true);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [captions, setShowCaptions] = useState(false);
  const [cue, setCue] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [time, setTime] = useState(0);
  const [preview, setPreview] = useState<number | null>(null);
  const [feedback, setFeedback] = useState("");
  const feedbackTimer = useRef(0);

  const host = state.hostSeat === state.seat;
  const running = state.playbackState === "playing";
  const ended = state.playbackState === "ended";
  const lobby = state.playbackState === "waiting" || ended;
  const offline = status !== "online";
  const controls = !running || visible || blocked || offline || preview !== null;
  const duration = episode.durationMs;

  function wake() {
    setVisible(true);
    clearTimeout(hide.current);
    hide.current = window.setTimeout(() => setVisible(false), 2600);
  }

  function notify(message: string) {
    setFeedback(message);
    clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setFeedback(""), 2200);
  }

  function align(force: boolean) {
    const media = video.current;
    if (!media) return;
    if (!running || offline) media.pause();
    if (offline || lobby || media.error || (!force && (media.seeking || blocked))) return;
    const target = targetMs(state, clock.now(), duration);
    // A data-saving browser may ignore preload until play() or a user gesture.
    if (media.readyState >= (force ? media.HAVE_METADATA : media.HAVE_FUTURE_DATA)) {
      const difference = target - media.currentTime * 1000;
      const timing = seekTiming.current;
      const { speed, seek } = correction(
        difference,
        running,
        force,
        performance.now() - timing.finished,
      );
      if (media.playbackRate !== speed) media.playbackRate = speed;
      if (seek) {
        timing.started = running ? performance.now() : 0;
        const position =
          running && !force && difference > 0
            ? catchUpMs(target, duration, timing.duration)
            : target;
        media.currentTime = position / 1000;
      }
    }
    if (running && target < duration && media.paused && !blocked) {
      play(media, () => setBlocked(true));
    }
  }

  const synchronize = useEffectEvent(align);
  useEffect(
    () =>
      party.start((next, connection) => {
        setState(next);
        setStatus(connection);
      }),
    [party],
  );

  useEffect(() => {
    synchronize(true);
  }, [state.anchorServerTime, state.anchorPosition, state.playbackState, status]);

  useEffect(() => {
    const events = ["pointermove", "pointerdown", "focusin", "keydown"] as const;
    for (const event of events) window.addEventListener(event, wake);
    const timer = window.setInterval(() => synchronize(false), 250);
    const restore = () => {
      if (!document.hidden) synchronize(true);
    };
    const changed = () => setFullscreen(Boolean(document.fullscreenElement));
    const pageshow = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload();
    };
    document.addEventListener("visibilitychange", restore);
    document.addEventListener("fullscreenchange", changed);
    window.addEventListener("pageshow", pageshow);
    return () => {
      for (const event of events) window.removeEventListener(event, wake);
      clearInterval(timer);
      clearTimeout(hide.current);
      clearTimeout(feedbackTimer.current);
      document.removeEventListener("visibilitychange", restore);
      document.removeEventListener("fullscreenchange", changed);
      window.removeEventListener("pageshow", pageshow);
    };
  }, []);

  useEffect(() => {
    const media = video.current;
    if (!media) return;
    setCaptions(media, captions ? "hidden" : "disabled");
    const track = media.textTracks[0];
    if (!track || !captions) return;
    const update = () => {
      const cues = Array.from(track.activeCues ?? []);
      setCue(cues.map((value) => (value instanceof VTTCue ? value.text : "")).join("\n"));
    };
    track.addEventListener("cuechange", update);
    update();
    return () => track.removeEventListener("cuechange", update);
  }, [captions, failed]);

  async function control(action: Action, positionMs?: number) {
    if (!host || busy || offline) return;
    setBusy(true);
    wake();
    // Keep the shared controls disabled during the API's 200ms minimum interval.
    // Acknowledged playback changes still reach every screen immediately.
    const [ok] = await Promise.all([
      party.control(action, positionMs),
      new Promise<void>((resolve) => window.setTimeout(resolve, 220)),
    ]);
    setBusy(false);
    setPreview(null);
    if (!ok) notify("最新の再生状態を確認しています");
  }

  function commitSeek() {
    if (preview !== null) void control("seek", preview);
  }

  if (status === "denied" || status === "voice" || status === "auth")
    return <Notice message={denialMessages[status]} retry />;
  if (status === "expired")
    return <Notice message="視聴の接続が切れました。もう一度参加してください。" retry />;

  const position = preview ?? (running ? time : state.anchorPosition);
  const primary = ended ? "もう一度みんなで見る" : "みんなで再生";
  const audio = muted || volume === 0;
  const statusText = offline
    ? "再接続中"
    : waiting && running
      ? "読み込み中"
      : ended
        ? "放送終了"
        : running
          ? "同期中"
          : lobby
            ? "開始前"
            : "一時停止中";

  return (
    <main
      ref={screen}
      className={lobby ? "theater lobby" : "theater"}
      data-controls={controls}
      data-playing={running}
    >
      <header className="bar">
        <img src={seal} alt="" width="36" height="36" />
        <h1>{lobby ? channel : episode.title}</h1>
        <output className="status">{statusText}</output>
        <span className="count">
          <Icon name="people" />
          {state.viewerCount}人
        </span>
        <span className="role">
          {host
            ? "あなたがホスト"
            : "ホスト " + state.hostSeat + "番 ・ あなた " + state.seat + "番"}
        </span>
      </header>
      <div className="picture">
        <video
          ref={video}
          aria-label={episode.title}
          preload="metadata"
          playsInline
          disablePictureInPicture
          disableRemotePlayback
          poster={"/" + episode.posterObjectKey}
          src={"/" + episode.videoObjectKey}
          onSeeking={(event) => setTime(Math.round(event.currentTarget.currentTime * 1000))}
          onSeeked={() => {
            const timing = seekTiming.current;
            timing.finished = performance.now();
            timing.duration = timing.started ? timing.finished - timing.started : 0;
            timing.started = 0;
          }}
          onTimeUpdate={(event) => setTime(Math.round(event.currentTarget.currentTime * 1000))}
          onWaiting={() => setWaiting(true)}
          onPlay={wake}
          onPlaying={() => {
            setBlocked(false);
            setWaiting(false);
          }}
          onCanPlay={() => {
            setWaiting(false);
            align(false);
          }}
          onLoadedMetadata={() => align(true)}
          onError={() => setFailed(true)}
        >
          <track
            kind="captions"
            label="日本語"
            srcLang="ja"
            src={"/" + episode.subtitleObjectKey}
            onError={() => notify("字幕を読み込めませんでした")}
          />
        </video>
        {ended && <img className="poster" src={"/" + episode.posterObjectKey} alt="" />}
        {captions && cue && !lobby && (
          <div className="cue">
            <span>{cue}</span>
          </div>
        )}
        {failed ? (
          <button
            type="button"
            className="overlay primary"
            onClick={() => {
              setFailed(false);
              video.current?.load();
            }}
          >
            映像を読み直す
          </button>
        ) : blocked && running && !offline ? (
          <button
            type="button"
            className="overlay primary"
            onClick={() => {
              align(true);
              if (video.current) play(video.current, () => setBlocked(true));
            }}
          >
            <Icon name="play" />
            視聴を開始
          </button>
        ) : (
          (offline || (waiting && running) || feedback) && (
            <output className="overlay message">
              {offline || waiting ? statusText : feedback}
            </output>
          )
        )}
      </div>
      <footer>
        {lobby && (
          <div className="program">
            <div>
              <p>
                {episode.description}
                <span>・</span>
                {formatTime(duration)}
              </p>
              <h2>{episode.title}</h2>
            </div>
            {host ? (
              <button
                type="button"
                className="primary"
                disabled={busy || offline || failed}
                onClick={() => void control(ended ? "restart" : "play")}
              >
                <Icon name={ended ? "reset" : "play"} />
                {primary}
              </button>
            ) : (
              <span className="standby">
                {ended ? "放送が終了しました" : "ホストの再生を待っています"}
              </span>
            )}
          </div>
        )}
        <fieldset className="transport" aria-label="視聴の操作">
          {!lobby && (
            <div className="position">
              {host ? (
                <input
                  aria-label="再生位置"
                  type="range"
                  min={0}
                  max={duration}
                  step={100}
                  disabled={offline || busy}
                  value={position}
                  aria-valuetext={formatTime(position)}
                  onChange={(event) => setPreview(event.currentTarget.valueAsNumber)}
                  onPointerUp={commitSeek}
                  onPointerCancel={() => setPreview(null)}
                  onKeyUp={commitSeek}
                  onBlur={() => setPreview(null)}
                />
              ) : (
                <progress aria-label="再生位置" value={position} max={duration} />
              )}
            </div>
          )}
          {!lobby && host && (
            <>
              <IconButton
                icon={running ? "pause" : "play"}
                label={running ? "一時停止" : "再開"}
                disabled={busy || offline}
                onClick={() => void control(running ? "pause" : "play")}
              />
              <IconButton
                icon="reset"
                label="最初から再生"
                disabled={busy || offline}
                onClick={() => void control("restart")}
              />
            </>
          )}
          {!lobby && (
            <span className="time">
              {formatTime(position)} / {formatTime(duration)}
            </span>
          )}
          <span className="spacer" />
          <IconButton
            icon={audio ? "silent" : "volume"}
            label={audio ? "音を出す" : "消音"}
            onClick={() => {
              if (!video.current) return;
              const value = volume || 1;
              setSound(video.current, value, !audio);
              setVolume(value);
              setMuted(!audio);
            }}
          />
          <input
            aria-label="音量"
            className="volume"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={muted ? 0 : volume}
            onChange={(event) => {
              if (!video.current) return;
              const value = event.currentTarget.valueAsNumber;
              setSound(video.current, value, false);
              setMuted(false);
              setVolume(value);
            }}
          />
          <IconButton
            icon="captions"
            label="日本語字幕"
            aria-pressed={captions}
            onClick={() => setShowCaptions(!captions)}
          />
          {!lobby && (
            <IconButton
              icon="sync"
              label="再生位置を同期"
              onClick={() => {
                party.refresh();
                align(true);
                notify("再生位置を同期しています");
              }}
            />
          )}
          {document.fullscreenEnabled && (
            <IconButton
              icon={fullscreen ? "contract" : "expand"}
              label={fullscreen ? "全画面を終了" : "全画面表示"}
              onClick={() => {
                const change = fullscreen
                  ? document.exitFullscreen()
                  : screen.current?.requestFullscreen();
                void change?.catch(() => notify("この環境では全画面にできません"));
              }}
            />
          )}
        </fieldset>
      </footer>
    </main>
  );
}
