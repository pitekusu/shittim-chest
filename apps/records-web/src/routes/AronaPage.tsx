import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Icon, IconButton } from "../arona/Icon";
import {
  OpeningMovie,
  episodeTitle,
  openingTitle,
  openingUrl,
  sceneUrl,
} from "../arona/OpeningMovie";
import { CameraPanel, ExpressionPanel, SettingsPanel } from "../arona/Panels";
import { useArona, type Arona } from "../arona/useArona";
import { setPublicPageMetadata } from "../lib/pageMetadata";
import styles from "../styles/arona.module.css";
import book from "../styles/book.module.css";

const closeups = {
  KeyF: "inspect",
  KeyB: "rear",
  KeyG: "R-palm",
  KeyU: "whole",
  KeyS: "skirt",
  KeyK: "knees",
  KeyL: "shoes",
} as const;

const models = [
  [1, "初代"],
  [2, "2代目"],
  [3, "3代目"],
  ["plana", "プラナ"],
  ["abe", "安倍晋三"],
] as const;

function Playback({ arona }: { readonly arona: Arona }) {
  const { settings, patch, ready, play, viewer } = arona;
  return (
    <footer className={styles.desk}>
      <div className={styles.playback}>
        <IconButton
          className={styles.play}
          icon={settings.playing ? "pause" : "play"}
          label={settings.playing ? "一時停止" : "再生"}
          disabled={!ready}
          onClick={play}
        />
        <select
          aria-label="モーション"
          value={settings.motion || arona.motions[0]?.id || ""}
          disabled={!ready}
          onChange={(e) => arona.motion(e.currentTarget.value)}
        >
          {!ready && <option value="">モーション</option>}
          {arona.motions.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <input
          className={styles.seek}
          ref={arona.seek}
          aria-label="再生位置"
          type="range"
          min="0"
          max="1000"
          defaultValue="0"
          disabled={!ready}
          onChange={(event) => {
            if (settings.playing) patch({ playing: false });
            viewer.current?.seek(Number(event.currentTarget.value) / 1000);
          }}
        />
        <span ref={arona.clock} className={styles.time} aria-hidden="true" hidden={!ready} />
        <select
          aria-label="再生速度"
          className={styles.speed}
          value={settings.speed}
          onChange={(e) => patch({ speed: Number(e.currentTarget.value) })}
        >
          {[0.25, 0.5, 1, 1.5, 2].map((v) => (
            <option key={v} value={v}>
              {v}×
            </option>
          ))}
        </select>
      </div>
      <div className={styles.tools}>
        <IconButton label="カメラ" icon="angle" popoverTarget="camera" disabled={!ready}>
          <span>カメラ</span>
        </IconButton>
        <IconButton
          label="自動回転"
          icon="orbit"
          aria-pressed={settings.auto}
          disabled={!ready}
          onClick={() =>
            patch({ auto: !settings.auto, playing: settings.auto ? settings.playing : true })
          }
        >
          <span>自動回転</span>
        </IconButton>
        <label className={styles.sky}>
          <Icon name="sky" />
          <select
            aria-label="背景"
            value={settings.background}
            onChange={(e) => patch({ background: Number(e.currentTarget.value) })}
          >
            {["空と水辺", "白", "紺", "透過"].map((name, i) => (
              <option value={i} key={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <IconButton label="表示設定" icon="settings" popoverTarget="display" />
      </div>
    </footer>
  );
}

function Loading({ arona }: { readonly arona: Arona }) {
  if (arona.ready) return null;
  const name = models.find(([id]) => id === arona.model)?.[1];
  return (
    <div className={styles.loading}>
      {arona.error ? (
        <>
          <p role="alert">{arona.error}</p>
          <button type="button" className={styles.textButton} onClick={arona.retry}>
            再試行
          </button>
        </>
      ) : (
        <>
          <output>
            {name}
            {arona.detailed ? "（高精細）" : ""}を読み込んでいます
          </output>
          <progress ref={arona.loading} max="1" aria-label="モデルの受信" />
        </>
      )}
      {arona.detailed && (
        <button type="button" className={styles.textButton} onClick={() => arona.showHd(false)}>
          軽量版に切り替える
        </button>
      )}
    </div>
  );
}

function ExitViewer() {
  const location = useLocation();
  const navigate = useNavigate();
  const state: unknown = location.state;
  if (state && typeof state === "object" && "fromRecords" in state && state.fromRecords === true) {
    return <IconButton icon="back" label="前の画面に戻る" onClick={() => void navigate(-1)} />;
  }
  return (
    <Link aria-label="議事録へ" title="議事録へ" to="/">
      <Icon name="back" />
    </Link>
  );
}

export default function AronaPage() {
  const [params] = useSearchParams();
  const movieOpen = params.get("movie") === "opening";
  const scene = params.get("mode") === "3d";
  const original = params.get("version") === "original";
  const arona = useArona(movieOpen);
  const { model, advanced, choose, ready, canvas, viewer, reset } = arona;
  const portrait = model === "abe";
  const character = portrait ? "安倍晋三" : model === "plana" ? "プラナ" : "アロナ";
  const page = useRef<HTMLElement>(null);
  const [hidden, setHidden] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullError, setFullError] = useState(false);

  useEffect(() => {
    if (movieOpen) {
      const fullEpisode = !scene && !original;
      setPublicPageMetadata(
        fullEpisode ? episodeTitle : openingTitle,
        (scene ? sceneUrl : openingUrl) + (original ? "&version=original" : ""),
        fullEpisode
          ? "「枕元に置けないプレゼント」全編4分06秒。合成音声による非公式の創作番組です。"
          : "アロナ、プラナ、安倍晋三が登場する12秒のオープニングです。",
      );
      return;
    }
    setPublicPageMetadata(
      character,
      "/arona",
      "3世代のアロナ、プラナ、安倍晋三を切り替えて、表情や動きを見比べられる3Dビューア。",
    );
  }, [character, movieOpen, scene, original]);

  useEffect(() => {
    window.scrollTo(0, 0);
    const change = () => setFullscreen(document.fullscreenElement === page.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  function toggleControls() {
    setHidden((v) => !v);
    canvas.current?.focus({ preventScroll: true });
  }
  async function toggleFullscreen() {
    try {
      setFullError(false);
      if (document.fullscreenElement) await document.exitFullscreen();
      else await page.current?.requestFullscreen();
    } catch {
      setFullError(true);
    }
  }
  const clean = hidden && ready;
  const modelLabel = typeof model === "number" ? models[model - 1][1] + character : character;
  return (
    <main
      className={`${book.binding} ${book.volume} ${styles.viewer}`}
      ref={page}
      aria-label="アロナ、プラナ、安倍晋三の3Dビューア"
      data-clean={clean || undefined}
    >
      <header className={styles.bar} hidden={clean}>
        <div className={styles.title}>
          <ExitViewer />
          <h1>
            {character}
            <span>3Dビューア</span>
          </h1>
        </div>
        <fieldset className={styles.generations} aria-label="3Dモデルの切り替え">
          {models.map(([id, name]) => (
            <button type="button" key={id} aria-pressed={id === model} onClick={() => choose(id)}>
              {name}
            </button>
          ))}
        </fieldset>
        <div className={styles.actions}>
          <IconButton
            label="画像を保存"
            icon="camera"
            disabled={!ready}
            onClick={() => void arona.save()}
          >
            <span>画像を保存</span>
          </IconButton>
          <IconButton
            className={styles.hide}
            label="操作パネルを隠す"
            icon="hide"
            disabled={!ready}
            onClick={toggleControls}
          />
          {document.fullscreenEnabled && (
            <IconButton
              className={styles.full}
              label={fullscreen ? "全画面を終了" : "全画面"}
              icon={fullscreen ? "contract" : "expand"}
              onClick={() => void toggleFullscreen()}
            />
          )}
        </div>
      </header>

      <div className={styles.stage} data-background={arona.settings.background} aria-busy={!ready}>
        <canvas
          key={arona.attempt}
          ref={canvas}
          className={styles.canvas}
          aria-label={modelLabel + "の3Dモデル"}
          aria-describedby="arona-gesture"
          tabIndex={0}
          onDoubleClick={reset}
          onKeyDown={(e) => {
            if (!ready || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
            if (e.key === " ") {
              e.preventDefault();
              arona.play();
            } else if (e.key === "Home" || e.code === "KeyR") {
              e.preventDefault();
              reset();
            } else if (e.code === "KeyH" || (clean && e.key === "Escape")) {
              toggleControls();
            } else if (/^[1-9]$/.test(e.key)) {
              const selected = arona.motions[Number(e.key) - 1];
              if (selected) arona.motion(selected.id);
            } else if ((advanced || portrait) && e.code === "KeyE") {
              document.getElementById("expression")?.togglePopover();
            } else if (portrait && e.code === "KeyS") {
              arona.frame(arona.settings.view === "hem" ? "full" : "hem");
            } else if (model === "plana" && (e.code === "KeyI" || e.code === "KeyJ")) {
              const view = e.code === "KeyI" ? "eyes" : "band";
              arona.frame(arona.settings.view === view ? "inspect" : view);
            } else if (advanced && Object.hasOwn(closeups, e.code)) {
              const view = closeups[e.code as keyof typeof closeups];
              arona.frame(arona.settings.view === view ? "full" : view);
            }
          }}
        >
          3D表示にはWebGL 2対応のブラウザが必要です。
        </canvas>
        <span className={styles.sr} id="arona-gesture">
          ドラッグで回転、ピンチかホイールで拡大・縮小、2本指かShift＋ドラッグで移動できます。
        </span>
        <Loading arona={arona} />
        {!clean && (
          <div className={styles.movieLink}>
            <strong>{openingTitle}</strong>
            <Link
              to={openingUrl}
              state={{ fromViewer: true }}
              aria-haspopup="dialog"
              aria-label={`動画を見る　${episodeTitle}（4分06秒）`}
            >
              <Icon name="play" />
              動画を見る
            </Link>
            <Link
              to={sceneUrl}
              state={{ fromViewer: true }}
              aria-haspopup="dialog"
              aria-label={`OPを3Dで見る　${openingTitle}（12秒）`}
            >
              <Icon name="orbit" />
              OPを3Dで見る
            </Link>
          </div>
        )}
        {ready && !clean && (
          <>
            <fieldset className={styles.distances} aria-label="表示範囲">
              {(
                [
                  ["full", "全身"],
                  ["waist", "上半身"],
                  ["head", "顔"],
                ] as const
              ).map(([id, name]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={arona.settings.view === id}
                  onClick={() => arona.frame(id)}
                >
                  {name}
                </button>
              ))}
            </fieldset>
            {(advanced || portrait) && (
              <IconButton
                className={styles.expression}
                icon="smile"
                label={portrait ? "表情" : "表情とヘイロー"}
                popoverTarget="expression"
              >
                <span>表情</span>
              </IconButton>
            )}
            <div className={styles.zoom}>
              <IconButton label="拡大" icon="zoomIn" onClick={() => viewer.current?.zoom(0.8)} />
              <IconButton label="縮小" icon="zoomOut" onClick={() => viewer.current?.zoom(1.25)} />
              <IconButton label="カメラをリセット" icon="reset" onClick={reset} />
            </div>
          </>
        )}
        {clean && (
          <IconButton
            className={styles.show}
            icon="show"
            label="操作パネルを表示"
            onClick={toggleControls}
          />
        )}
        {arona.warning && <output className={styles.notice}>{arona.warning}</output>}
        {fullError && (
          <button className={styles.notice} type="button" onClick={() => setFullError(false)}>
            全画面表示を利用できません。閉じる
          </button>
        )}
      </div>
      <div hidden={clean}>
        <Playback arona={arona} />
      </div>
      <CameraPanel arona={arona} />
      <SettingsPanel
        arona={arona}
        fullscreen={fullscreen}
        hide={toggleControls}
        toggle={() => void toggleFullscreen()}
      />
      {(advanced || portrait) && ready && <ExpressionPanel arona={arona} />}
      {movieOpen && <OpeningMovie scene={scene} original={original} />}
    </main>
  );
}
