import { useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import episode from "../assets/arona/christmas.mp4";
import episodeCaptions from "../assets/arona/christmas.vtt?no-inline";
import episodePoster from "../assets/arona/christmas.webp";
import first from "../assets/arona/opening-original.mp4";
import captions from "../assets/arona/opening.vtt?no-inline";
import oldCaptions from "../assets/arona/opening-original.vtt?no-inline";
import poster from "../assets/arona/opening.webp";
import styles from "../styles/arona.module.css";
import { Icon, IconButton } from "./Icon";
import { OpeningScene } from "./OpeningScene";
import { play, resumePlayback, type Playback } from "./opening/playback";

export const openingTitle = "アロプラ安倍ちゃんねる";
export const episodeTitle = `${openingTitle}　クリスマス特別編`;
export const openingUrl = "/arona?movie=opening";
export const sceneUrl = openingUrl + "&mode=3d";

export function OpeningMovie({
  scene,
  original,
}: {
  readonly scene: boolean;
  readonly original: boolean;
}) {
  const navigate = useNavigate();
  const state: unknown = useLocation().state;
  const fromViewer =
    !!state && typeof state === "object" && "fromViewer" in state && state.fromViewer === true;
  const navigation = useNavigationType();
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const subtitleMode = useRef<TextTrackMode | undefined>(undefined);
  const episodeTime = useRef(0);
  const fullEpisode = !scene && !original;
  const subtitles = original ? oldCaptions : scene ? captions : episodeCaptions;
  const playback = useRef<Playback>({
    time: 0,
    play: !scene && fromViewer && navigation === "PUSH",
    speed: 1,
    muted: false,
    volume: 1,
  });
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);

  function switchTo(showScene: boolean, previous: boolean) {
    if (video.current) subtitleMode.current = video.current.textTracks[0]?.mode;
    const current = scene ? dialog.current?.querySelector("audio") : video.current;
    if (current && current.readyState && !current.error) {
      playback.current = {
        time: current.ended ? 0 : current.currentTime,
        play: !current.paused,
        speed: current.playbackRate,
        muted: current.muted,
        volume: current.volume,
      };
      current.pause();
    }
    // Only the first 12 seconds share a timeline with the two opening cuts.
    if (fullEpisode && playback.current.time >= 12) {
      episodeTime.current = playback.current.time;
      playback.current.time = 0;
    } else if (!showScene && !previous && episodeTime.current) {
      playback.current.time = episodeTime.current;
      episodeTime.current = 0;
    }
    setFailed(false);
    void navigate((showScene ? sceneUrl : openingUrl) + (previous ? "&version=original" : ""), {
      replace: true,
      state,
    });
  }

  useLayoutEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    video.current?.focus();
    return () => modal?.close();
  }, []);

  useLayoutEffect(() => {
    const player = video.current;
    if (!player) return;
    if (subtitleMode.current && player.textTracks[0]) {
      player.textTracks[0].mode = subtitleMode.current;
    }
    resumePlayback(player, playback.current);
    return () => player.pause();
  }, [original, scene]);

  return (
    <dialog
      ref={dialog}
      className={styles.movie}
      data-scene={scene || undefined}
      aria-labelledby="opening-title"
      closedby="any"
      onClose={(event) => {
        if (event.currentTarget.open || !event.currentTarget.isConnected) return;
        if (fromViewer) void navigate(-1);
        else void navigate("/arona", { replace: true });
      }}
    >
      <header>
        <h2 id="opening-title">{openingTitle}</h2>
        <select
          aria-label={scene ? "オープニングの比較" : "再生する動画"}
          value={original ? "original" : "current"}
          onChange={(event) => switchTo(scene, event.currentTarget.value === "original")}
        >
          <option value="current">{scene ? "現行版" : "本編 4:06"}</option>
          <option value="original">{scene ? "旧版" : "旧OP 0:12"}</option>
        </select>
        <button
          type="button"
          className={styles.modeSwitch}
          onClick={() => switchTo(!scene, original)}
        >
          <Icon name={scene ? "play" : "orbit"} />
          {scene ? "動画を見る" : "OPを3Dで見る"}
        </button>
        <IconButton
          icon="close"
          label={scene ? "3D版を閉じる" : "動画を閉じる"}
          onClick={() => dialog.current?.close()}
        />
      </header>
      {scene ? (
        <OpeningScene
          key={retry}
          playback={playback}
          original={original}
          subtitles={subtitles}
          retry={() => setRetry((n) => n + 1)}
        />
      ) : (
        <video
          key={original ? "original" : "current"}
          ref={video}
          src={original ? first : episode}
          aria-label={original ? `${openingTitle}　旧版オープニング` : episodeTitle}
          controls
          playsInline
          poster={original ? poster : episodePoster}
          preload="none"
          onError={() => setFailed(true)}
        >
          <track kind="captions" label="日本語" srcLang="ja" src={subtitles} />
        </video>
      )}
      {!scene && failed && (
        <div role="alert" className={styles.movieError}>
          動画を再生できませんでした。
          <button
            type="button"
            onClick={() => {
              const player = video.current;
              if (!player) return;
              setFailed(false);
              player.load();
              play(player);
            }}
          >
            再試行
          </button>
        </div>
      )}
    </dialog>
  );
}
