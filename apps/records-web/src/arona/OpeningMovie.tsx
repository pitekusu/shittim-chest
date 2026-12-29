import { useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import ultra from "../assets/arona/opening-4k.mp4";
import hd from "../assets/arona/opening.mp4";
import captions from "../assets/arona/opening.vtt?no-inline";
import poster from "../assets/arona/opening.webp";
import styles from "../styles/arona.module.css";
import { IconButton } from "./Icon";

export const openingTitle = "アロプラ安倍ちゃんねる";
export const openingUrl = "/arona?movie=opening";

// A browser can require another tap for unmuted playback. Keep native controls available.
function play(video: HTMLVideoElement) {
  void video.play().catch(() => {
    // A load or decoding failure is reported by the media element's error event.
  });
}

export function OpeningMovie() {
  const navigate = useNavigate();
  const state: unknown = useLocation().state;
  const fromViewer =
    !!state && typeof state === "object" && "fromViewer" in state && state.fromViewer === true;
  const navigation = useNavigationType();
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [source, setSource] = useState({
    url: hd,
    time: 0,
    play: fromViewer && navigation === "PUSH",
  });
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const modal = dialog.current;
    const player = video.current;
    modal?.showModal();
    player?.focus();
    return () => {
      player?.pause();
      modal?.close();
    };
  }, []);

  useLayoutEffect(() => {
    const player = video.current;
    if (player && source.play) play(player);
  }, [source]);

  return (
    <dialog
      ref={dialog}
      className={styles.movie}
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
          aria-label="動画の画質"
          value={source.url}
          onChange={(event) => {
            const player = video.current;
            if (!player) return;
            setSource({
              url: event.currentTarget.value,
              time: player.ended ? 0 : player.readyState ? player.currentTime : source.time,
              play: !player.paused || failed,
            });
            setFailed(false);
          }}
        >
          <option value={hd}>1080p</option>
          <option value={ultra}>4K</option>
        </select>
        <IconButton icon="close" label="動画を閉じる" onClick={() => dialog.current?.close()} />
      </header>
      <video
        ref={video}
        src={source.url}
        aria-label={openingTitle}
        controls
        playsInline
        poster={poster}
        preload={source.time > 0 ? "metadata" : "none"}
        onLoadedMetadata={(event) => {
          if (source.time) event.currentTarget.currentTime = source.time;
        }}
        onError={() => setFailed(true)}
      >
        <track kind="captions" label="日本語" srcLang="ja" src={captions} />
      </video>
      {failed && (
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
