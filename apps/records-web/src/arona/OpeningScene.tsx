import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import mix from "../assets/arona/opening.m4a?url";
import oldMix from "../assets/arona/opening-original.m4a?url";
import styles from "../styles/arona.module.css";
import { IconButton } from "./Icon";
import { play, resumePlayback, type Playback } from "./opening/playback";
import type { Stage } from "./opening/stage";

interface Props {
  readonly original: boolean;
  readonly subtitles: string;
  readonly playback: RefObject<Playback>;
  readonly retry: () => void;
}

const cameras = [
  ["auto", "本編カメラ"],
  ["wide", "全身"],
  ["arona", "アロナ"],
  ["plana", "プラナ"],
  ["abe", "シンゾー"],
];
const arrows: Record<string, [number, number]> = {
  ArrowLeft: [10, 0],
  ArrowRight: [-10, 0],
  ArrowUp: [0, 5],
  ArrowDown: [0, -5],
};

export function OpeningScene({ original, subtitles, playback, retry }: Props) {
  const sound = useRef<HTMLAudioElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<Stage | null>(null);
  const seek = useRef<HTMLInputElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const progress = useRef<HTMLProgressElement>(null);
  const redraw = useRef(() => {});
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [audioError, setAudioError] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [view, setView] = useState("auto");
  const [effects, setEffects] = useState(true);
  const preview = useRef(true);

  // Use the actual audio clock, also after a slow frame, a seek, or a change of voice.
  const render = useEffectEvent((scene: Stage) => {
    const audio = sound.current;
    if (!audio || error || audioError) return false;
    const time = audio.currentTime;
    if (!audio.paused || time > 0) preview.current = false;
    const seconds = time.toFixed(1);
    if (seek.current) {
      seek.current.value = String(time);
      seek.current.setAttribute("aria-valuetext", seconds + "秒");
    }
    if (clock.current) clock.current.textContent = seconds + " / 12秒";
    scene.draw(preview.current ? 9.95 : time, { original, view, effects, playing: !audio.paused });
    return !audio.paused;
  });

  useEffect(() => {
    if (!canvas.current) return;
    const element = canvas.current;
    const request = new AbortController();
    const { signal } = request;
    let frame = 0;
    function failed() {
      if (signal.aborted) return;
      sound.current?.pause();
      setError("3Dを表示できませんでした。動画版でも再生できます。");
    }
    function draw() {
      frame = 0;
      if (!stage.current || signal.aborted) return;
      try {
        if (render(stage.current)) schedule();
      } catch {
        failed();
      }
    }
    function schedule() {
      if (!frame && !signal.aborted) frame = requestAnimationFrame(draw);
    }
    redraw.current = schedule;
    async function open() {
      try {
        const { createStage } = await import("./opening/stage.js");
        if (signal.aborted) return;
        const instance = await createStage(element, signal, {
          progress(value) {
            if (progress.current) progress.current.value = value;
          },
          redraw: schedule,
          failed,
        });
        if (signal.aborted) {
          instance.dispose();
          return;
        }
        stage.current = instance;
        draw();
        setReady(true);
      } catch {
        failed();
      }
    }
    void open();
    return () => {
      request.abort();
      cancelAnimationFrame(frame);
      stage.current?.dispose();
      stage.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const audio = sound.current;
    if (!audio) return;
    const state = playback.current;
    preview.current = !state.time && !state.play;
    resumePlayback(audio, { ...state, play: false });
    redraw.current();
  }, [playback, original]);

  useLayoutEffect(() => {
    const audio = sound.current;
    if (!audio || !ready || error || audioError) return;
    if (playback.current.play) play(audio);
    return () => audio.pause();
  }, [playback, original, ready, error, audioError]);

  useEffect(() => {
    redraw.current();
  }, [view, effects]);

  function toggle() {
    const audio = sound.current;
    if (!audio || !ready || error || audioError) return;
    if (audio.paused) {
      if (audio.ended || audio.currentTime >= 12) audio.currentTime = 0;
      play(audio);
    } else audio.pause();
  }
  function reset() {
    stage.current?.reset();
  }
  const failure =
    error || (audioError ? "音声を読み込めませんでした。動画版でも再生できます。" : "");
  return (
    <>
      <audio
        ref={sound}
        src={original ? oldMix : mix}
        preload="auto"
        onError={() => setAudioError(true)}
        onLoadedMetadata={() => setAudioError(false)}
        onPlay={() => {
          setPlaying(true);
          redraw.current();
        }}
        onPause={() => {
          setPlaying(false);
          redraw.current();
        }}
        onRateChange={(event) => setSpeed(event.currentTarget.playbackRate)}
        onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
        onSeeked={() => redraw.current()}
      >
        <track kind="captions" label="日本語" srcLang="ja" src={subtitles} />
      </audio>
      <div className={styles.screen} aria-busy={!ready && !failure}>
        <canvas
          ref={canvas}
          tabIndex={ready ? 0 : -1}
          aria-label="アロプラ安倍ちゃんねるの3Dステージ"
          aria-describedby="opening-gesture"
          onDoubleClick={reset}
          onKeyDown={(event) => {
            if (event.ctrlKey || event.altKey || event.metaKey) return;
            const k = event.key;
            if (k === " ") toggle();
            else if (k === "Home" || k === "0") reset();
            else if (k === "+" || k === "=") stage.current?.zoom(0.8);
            else if (k === "-") stage.current?.zoom(1.25);
            else if (Object.hasOwn(arrows, k)) stage.current?.rotate(...arrows[k]);
            else return;
            event.preventDefault();
          }}
        />
        {(!ready || failure) && (
          <div className={styles.sceneStatus}>
            {failure ? (
              <>
                <p role="alert">{failure}</p>
                <button className={styles.textButton} type="button" onClick={retry}>
                  再試行
                </button>
              </>
            ) : (
              <>
                <output>3Dステージを準備しています</output>
                <progress ref={progress} max="1" aria-label="3Dデータの受信" />
              </>
            )}
          </div>
        )}
      </div>
      <fieldset
        className={styles.sceneControls}
        disabled={!ready || !!failure}
        aria-label="3D版の操作"
      >
        <div className={styles.transport}>
          <IconButton
            className={styles.play}
            icon={playing ? "pause" : "play"}
            label={playing ? "一時停止" : "再生"}
            onClick={toggle}
          />
          <input
            ref={seek}
            className={styles.seek}
            aria-label="3D版の再生位置"
            type="range"
            min="0"
            max="12"
            step="0.01"
            defaultValue="0"
            onChange={(event) => {
              const audio = sound.current;
              if (!audio) return;
              audio.pause();
              preview.current = false;
              audio.currentTime = event.currentTarget.valueAsNumber;
              redraw.current();
            }}
          />
          <span ref={clock} aria-hidden="true" className={styles.sceneClock}>
            0.0 / 12秒
          </span>
          <select
            aria-label="3D版の再生速度"
            value={speed}
            onChange={(event) => {
              if (sound.current) sound.current.playbackRate = Number(event.currentTarget.value);
            }}
          >
            {[0.25, 0.5, 1, 1.5, 2].map((value) => (
              <option key={value} value={value}>
                {value}×
              </option>
            ))}
          </select>
          <IconButton
            icon={muted ? "silent" : "volume"}
            label={muted ? "音を出す" : "消音"}
            onClick={() => {
              if (sound.current) sound.current.muted = !sound.current.muted;
            }}
          />
        </div>
        <div className={styles.shotTools}>
          <select
            aria-label="3D版のカメラ"
            value={view}
            onChange={(event) => {
              setView(event.currentTarget.value);
              reset();
            }}
          >
            {cameras.map(([value, name]) => (
              <option value={value} key={value}>
                {name}
              </option>
            ))}
          </select>
          <IconButton icon="reset" label="視点を戻す" onClick={reset} />
          <IconButton
            icon={effects ? "show" : "hide"}
            label="字幕と演出"
            aria-pressed={effects}
            onClick={() => setEffects((v) => !v)}
          >
            字幕と演出
          </IconButton>
        </div>
      </fieldset>
      <p className={styles.sr} id="opening-gesture">
        ドラッグか矢印キーで回転、ピンチ・ホイール・＋−キーで拡大縮小。スペースで再生と一時停止、0で視点を戻します。
      </p>
    </>
  );
}
