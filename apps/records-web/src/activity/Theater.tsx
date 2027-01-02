import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Icon, IconButton } from "../arona/Icon";
import { play, setCaptions, setSound } from "../video/playback";
import type { Connection } from "./connection";
import { bufferedAt, loadCaptions, openStream, supportsStream } from "./stream";
import {
  type Broadcast,
  type Episode,
  type ServerClock,
  catchUpMs,
  correction,
  formatTime,
  targetMs,
} from "./sync";

interface Props {
  readonly episode: Episode;
  readonly connection: Connection;
  readonly broadcast: Broadcast | null;
  readonly clock: ServerClock;
  readonly online: boolean;
  readonly onAir: boolean;
  readonly toStation: () => void;
  readonly toArchives: () => void;
}

export function Theater({
  episode,
  connection,
  broadcast,
  clock,
  online,
  onAir,
  toStation,
  toArchives,
}: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const screen = useRef<HTMLElement>(null);
  const seekTiming = useRef({ started: 0, finished: -Infinity, duration: 0 });
  const hide = useRef(0);
  // Let viewers see the entire on-air poster, including the title and credits.
  // Volume, captions and navigation are still available on the first input.
  const [visible, setVisible] = useState(
    () => !broadcast || broadcast.startsAt <= connection.current.serverTime,
  );
  const [blocked, setBlocked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [generation, reload] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [captions, setShowCaptions] = useState(false);
  const [cue, setCue] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [time, setTime] = useState(0);
  const [feedback, setFeedback] = useState("");
  const feedbackTimer = useRef(0);

  const [paused, setPaused] = useState(true);
  const [ended, setEnded] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const controls = visible || blocked || failed || !online || (paused && !broadcast);
  const duration = episode.durationMs;
  const { episodeId, version, delivery } = episode;
  const startsAt = broadcast?.startsAt;
  const unsupported = delivery && !supportsStream();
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

  function resume(media: HTMLVideoElement) {
    if (!online || media.error || !media.paused) return;
    if (startsAt !== undefined && clock.now() < startsAt) return;
    play(media, () => {
      // A browser may require muted autoplay. Sound is a local preference.
      if (!broadcast || media.muted) {
        setBlocked(true);
        return;
      }
      media.muted = true;
      setMuted(true);
      setQuiet(true);
      play(media, () => setBlocked(true));
    });
  }

  function align(force: boolean) {
    const media = video.current;
    if (!media || !broadcast || !online || media.error || blocked || failed) return;
    const now = clock.now();
    if (now < broadcast.startsAt) return;
    const target = targetMs(broadcast, now);
    if (target >= duration) {
      media.pause();
      return;
    }
    // A slow join can leave a seek waiting for a fragment that the live
    // window has skipped. Resume as soon as the current broadcast is playable.
    if (
      media.seeking &&
      !force &&
      (!delivery ||
        bufferedAt(media.buffered, media.currentTime) ||
        !bufferedAt(media.buffered, target / 1000))
    )
      return;
    const timing = seekTiming.current;
    const diff = target - media.currentTime * 1000;
    if (media.readyState >= media.HAVE_METADATA) {
      const { speed, seek } = correction(diff, force, performance.now() - timing.finished);
      if (media.playbackRate !== speed) media.playbackRate = speed;
      if (seek) {
        timing.started = performance.now();
        const position =
          !force && !media.seeking && diff > 0
            ? catchUpMs(target, duration, timing.duration)
            : target;
        media.currentTime = position / 1000;
      }
    } else if (force && target > 0) {
      // Set the default start position before a late joiner hears the beginning.
      media.currentTime = target / 1000;
    }
    resume(media);
  }

  const archivePaused = useRef(false);
  const retryPosition = useRef(0);
  const synchronize = useEffectEvent(align);
  const start = useEffectEvent(() => {
    const media = video.current;
    if (!media) return;
    if (!online) {
      media.pause();
      return;
    }
    if (broadcast) align(true);
    else if (!archivePaused.current) resume(media);
  });
  const notifyFailure = useEffectEvent(() => {
    video.current?.pause();
    setFailed(true);
  });
  const notifyCaptionFailure = useEffectEvent(() => notify("字幕を読み込めませんでした"));
  // Clock samples replace the episode metadata on every poll. Keep one
  // decoder until a disconnect or an explicit retry. A successful state
  // check then opens a new live window or restores the personal archive.
  useEffect(() => {
    const media = video.current;
    if (!delivery || !media || !online) return;
    const close = openStream(
      media,
      connection,
      { episodeId, version },
      duration,
      startsAt,
      notifyFailure,
    );
    // Keep the archive position and pause preference across decoder retries.
    if (startsAt === undefined && retryPosition.current > 0) {
      media.currentTime = retryPosition.current;
      retryPosition.current = 0;
    }
    return () => {
      if (startsAt === undefined) retryPosition.current = media.currentTime;
      close?.();
    };
  }, [connection, episodeId, version, duration, startsAt, delivery, online, generation]);
  useEffect(() => {
    const media = video.current;
    if (!delivery || !media) return;
    const track = media.textTracks[0] ?? media.addTextTrack("captions", "日本語", "ja");
    if (!captions || !online) return;
    return loadCaptions(track, connection, { episodeId, version }, notifyCaptionFailure);
  }, [connection, episodeId, version, delivery, captions, online, generation]);
  useEffect(() => start(), [online, generation]);
  useEffect(() => {
    if (startsAt === undefined) return;
    // Keep the native poster on air while the first media samples arrive.
    // Use the same server clock as late joins, independent of download speed.
    const remaining = startsAt - clock.now();
    if (remaining > 0) {
      const cue = window.setTimeout(() => synchronize(false), remaining + 1);
      return () => clearTimeout(cue);
    }
  }, [clock, startsAt]);
  useEffect(() => {
    const events = ["pointermove", "pointerdown", "focusin", "keydown"] as const;
    for (const event of events) window.addEventListener(event, wake);
    const timer = window.setInterval(() => synchronize(false), 250);
    const restore = () => {
      if (!document.hidden) synchronize(true);
    };
    const changed = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("visibilitychange", restore);
    document.addEventListener("fullscreenchange", changed);
    return () => {
      for (const event of events) window.removeEventListener(event, wake);
      clearInterval(timer);
      clearTimeout(hide.current);
      clearTimeout(feedbackTimer.current);
      document.removeEventListener("visibilitychange", restore);
      document.removeEventListener("fullscreenchange", changed);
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
  }, [captions, failed, online, generation]);

  function readSound(media: HTMLMediaElement) {
    // The device can supply an initial gain other than 1. Match the slider's 1% steps.
    setVolume(Math.round(media.volume * 100) / 100);
    setMuted(media.muted);
  }

  function sound(value: number, silent: boolean) {
    const media = video.current;
    if (!media) return;
    setQuiet(false);
    setSound(media, value, silent);
    readSound(media);
    if (broadcast && media.paused) resume(media);
  }

  function toggleArchive() {
    const media = video.current;
    if (!media || broadcast || !online) return;
    if (media.paused) {
      archivePaused.current = false;
      if (media.ended) media.currentTime = 0;
      resume(media);
    } else {
      archivePaused.current = true;
      media.pause();
    }
  }

  const silent = muted || volume === 0;
  const statusText = !online ? "再接続中" : broadcast ? "放送中" : "アーカイブ";
  return (
    <main ref={screen} className="theater" data-controls={controls}>
      <header className="bar">
        {broadcast ? (
          <button type="button" onClick={toArchives}>
            アーカイブ
          </button>
        ) : (
          <IconButton icon="back" label="アーカイブに戻る" onClick={toArchives} />
        )}
        <h1 title={episode.title}>{episode.title}</h1>
        <output className="status" data-live={!!broadcast && online}>
          {statusText}
        </output>
        {!broadcast && (
          <button type="button" onClick={toStation}>
            {onAir ? "放送中の番組へ" : "放送に戻る"}
          </button>
        )}
      </header>
      <div className="picture">
        {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- Public videos use the track below. Private videos use addTextTrack with authenticated WebVTT. */}
        <video
          ref={video}
          aria-label={episode.title}
          preload="auto"
          playsInline
          disablePictureInPicture
          disableRemotePlayback
          poster={"/" + episode.posterObjectKey}
          src={episode.delivery ? undefined : "/" + episode.videoObjectKey}
          onLoadStart={() => setFailed(false)}
          onSeeked={() => {
            const timing = seekTiming.current;
            const automatic = timing.started !== 0;
            timing.finished = performance.now();
            timing.duration = timing.started ? timing.finished - timing.started : 0;
            timing.started = 0;
            if (
              broadcast &&
              !automatic &&
              Math.abs(
                targetMs(broadcast, clock.now()) - (video.current?.currentTime ?? 0) * 1000,
              ) > 800
            )
              align(true);
          }}
          onTimeUpdate={(event) => setTime(Math.round(event.currentTarget.currentTime * 1000))}
          onWaiting={() => setWaiting(true)}
          onPlay={(event) => {
            setPaused(false);
            setEnded(false);
            if (visible || !broadcast || event.currentTarget.muted) wake();
          }}
          onPause={() => setPaused(true)}
          onEnded={() => {
            setEnded(true);
            archivePaused.current = true;
          }}
          onVolumeChange={(event) => readSound(event.currentTarget)}
          onPlaying={(event) => {
            readSound(event.currentTarget);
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
          {!episode.delivery && (
            <track
              kind="captions"
              label="日本語"
              srcLang="ja"
              src={"/" + episode.subtitleObjectKey}
              onError={() => notify("字幕を読み込めませんでした")}
            />
          )}
        </video>
        {captions && cue && (
          <div className="cue">
            <span>{cue}</span>
          </div>
        )}
        {!online || feedback ? (
          <output className="overlay message">{!online ? statusText : feedback}</output>
        ) : unsupported ? (
          <output className="overlay message">
            この端末では再生できません。PC版のDiscordでお試しください。
          </output>
        ) : failed || (blocked && broadcast) ? (
          <button
            type="button"
            className="overlay primary"
            onClick={() => {
              const media = video.current;
              if (!media) return;
              setFailed(false);
              setBlocked(false);
              if (failed && delivery) {
                reload((value) => value + 1);
                return;
              }
              if (failed) media.load();
              if (broadcast) media.currentTime = targetMs(broadcast, clock.now()) / 1000;
              resume(media);
            }}
          >
            映像を読み直す
          </button>
        ) : !broadcast && (blocked || ended) ? (
          <button type="button" className="overlay primary" onClick={toggleArchive}>
            <Icon name={ended ? "reset" : "play"} />
            {ended ? "もう一度見る" : "再生する"}
          </button>
        ) : (
          waiting && <output className="overlay message">読み込み中</output>
        )}
      </div>
      <footer>
        <fieldset className="transport" aria-label="視聴の操作">
          <div className="position">
            {broadcast ? (
              <progress aria-label="放送の進み具合" value={time} max={duration} />
            ) : (
              <input
                aria-label="再生位置"
                type="range"
                min={0}
                max={duration}
                step={100}
                disabled={!online || failed}
                value={time}
                aria-valuetext={formatTime(time)}
                onChange={(event) => {
                  if (!video.current) return;
                  const value = event.currentTarget.valueAsNumber;
                  video.current.currentTime = value / 1000;
                  setTime(value);
                  setEnded(false);
                }}
              />
            )}
          </div>
          {!broadcast && (
            <IconButton
              icon={paused ? "play" : "pause"}
              label={paused ? "再生" : "一時停止"}
              disabled={!online || failed}
              onClick={toggleArchive}
            />
          )}
          <span className="time">
            {formatTime(time)} / {formatTime(duration)}
          </span>
          <span className="spacer" />
          <IconButton
            icon={silent ? "silent" : "volume"}
            label={silent ? "音を出す" : "消音"}
            onClick={() => sound(volume || 1, !silent)}
          >
            {quiet && <span>音を出す</span>}
          </IconButton>
          <input
            aria-label="音量"
            className="volume"
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={muted ? 0 : volume}
            onChange={(event) => sound(event.currentTarget.valueAsNumber, false)}
          />
          <IconButton
            icon="captions"
            label="日本語字幕"
            aria-pressed={captions}
            onClick={() => setShowCaptions(!captions)}
          />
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
