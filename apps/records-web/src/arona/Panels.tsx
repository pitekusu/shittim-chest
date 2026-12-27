import { IconButton } from "./Icon";
import type { View } from "./viewer";
import type { Arona } from "./useArona";
import styles from "../styles/arona.module.css";

const closePopover = (id: string) => document.getElementById(id)?.hidePopover();

function PanelTitle({ id, title }: { readonly id: string; readonly title: string }) {
  return (
    <div className={styles.panelTitle}>
      <h2 id={id + "-label"}>{title}</h2>
      <IconButton
        icon="close"
        label={title + "を閉じる"}
        popoverTarget={id}
        popoverTargetAction="hide"
      />
    </div>
  );
}

function ModelSwitch({ arona }: { readonly arona: Arona }) {
  const label = arona.model === "plana" ? "プラナのモデル" : "3代目のモデル";
  return (
    <label>
      {label}
      <select
        aria-label={label}
        value={arona.detailed ? "hd" : "lite"}
        onChange={(e) => arona.showHd(e.currentTarget.value === "hd")}
      >
        <option value="hd">高精細</option>
        <option value="lite">軽量</option>
      </select>
    </label>
  );
}

export function SettingsPanel({
  arona,
  fullscreen,
  hide,
  toggle,
}: {
  readonly arona: Arona;
  readonly fullscreen: boolean;
  readonly hide: () => void;
  readonly toggle: () => void;
}) {
  const { advanced, model, settings, patch } = arona;
  return (
    <section className={styles.panel} id="display" aria-labelledby="display-label" popover="auto">
      <PanelTitle id="display" title="表示設定" />
      {advanced && <ModelSwitch arona={arona} />}
      <label>
        描画品質
        <select
          aria-label="描画品質"
          value={settings.quality}
          onChange={(e) => patch({ quality: e.currentTarget.value as "low" | "auto" | "fine" })}
        >
          <option value="fine">高精細</option>
          <option value="auto">自動</option>
          <option value="low">軽量</option>
        </select>
      </label>
      {advanced && (
        <>
          <label>
            質感
            <select
              aria-label="質感"
              value={settings.finish}
              onChange={(e) =>
                patch({ finish: e.currentTarget.value === "studio" ? "studio" : "cel" })
              }
            >
              <option value="cel">セル画調</option>
              <option value="studio">立体調</option>
            </select>
          </label>
          <label>
            布の織り目
            <select
              aria-label="布の織り目"
              value={settings.weave}
              onChange={(e) => patch({ weave: Number(e.currentTarget.value) })}
            >
              <option value={0}>なし</option>
              <option value={0.5}>控えめ</option>
              <option value={1}>標準</option>
              <option value={1.6}>強め</option>
            </select>
          </label>
        </>
      )}
      <div className={styles.mobileActions}>
        <IconButton
          icon="hide"
          label="操作パネルを隠す"
          disabled={!arona.ready}
          onClick={() => {
            closePopover("display");
            hide();
          }}
        >
          操作を隠す
        </IconButton>
        {document.fullscreenEnabled && (
          <IconButton
            icon={fullscreen ? "contract" : "expand"}
            label={fullscreen ? "全画面を終了" : "全画面"}
            onClick={() => {
              closePopover("display");
              toggle();
            }}
          >
            {fullscreen ? "全画面を終了" : "全画面"}
          </IconButton>
        )}
      </div>
      <h3>操作方法</h3>
      <dl>
        <dt>回転</dt>
        <dd>ドラッグ・矢印キー</dd>
        <dt>拡大・縮小</dt>
        <dd>ピンチ・ホイール・＋／−</dd>
        <dt>移動</dt>
        <dd>2本指・Shift＋ドラッグ</dd>
        <dt>再生・停止</dt>
        <dd>スペースキー</dd>
        <dt>モーション</dt>
        <dd>1〜{arona.motions.length || "…"}</dd>
        <dt>全身に戻す</dt>
        <dd>R・Home</dd>
        {advanced && (
          <>
            <dt>顔・後ろ髪</dt>
            <dd>F・B</dd>
            {model === "plana" && (
              <>
                <dt>目元・リボン</dt>
                <dd>I・J</dd>
              </>
            )}
            <dt>表情とヘイロー</dt>
            <dd>E</dd>
            <dt>手元・傘</dt>
            <dd>G・U</dd>
            <dt>スカート・膝・靴</dt>
            <dd>S・K・L</dd>
          </>
        )}
        <dt>パネル表示</dt>
        <dd>H</dd>
      </dl>
      <p>モデルにフォーカスするとキー操作ができます。ダブルタップで全身に戻ります。</p>
      <p>ブルーアーカイブの非公式ファン作品です。</p>
    </section>
  );
}

export function ExpressionPanel({ arona }: { readonly arona: Arona }) {
  const { settings, patch, expressions, halos } = arona;
  // Both preview sheets show the final four rows of the model’s palette.
  const reactions = expressions.slice(-12);
  const choose = (expression: string) => patch({ expression, halo: "" });
  return (
    <section
      className={`${styles.panel} ${styles.expressionPanel}`}
      id="expression"
      aria-labelledby="expression-label"
      popover="auto"
    >
      <PanelTitle id="expression" title="表情とヘイロー" />
      <label>
        表情
        <select
          value={settings.expression}
          aria-label="表情"
          onChange={(e) => choose(e.currentTarget.value)}
        >
          {expressions.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        ヘイロー
        <select
          value={settings.halo}
          aria-label="ヘイロー"
          onChange={(e) => patch({ halo: e.currentTarget.value })}
        >
          <option value="">表情に合わせる</option>
          {halos.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <div className={styles.faces} data-plana={arona.model === "plana" || undefined}>
        {reactions.map((item) => (
          <button
            type="button"
            key={item.id}
            aria-label={item.name}
            title={item.name}
            aria-pressed={settings.expression === item.id}
            onClick={() => choose(item.id)}
          >
            <span aria-hidden="true" />
            <span>{item.name}</span>
          </button>
        ))}
      </div>
      <button type="button" className={styles.textButton} onClick={() => choose("Auto")}>
        表情をおまかせに戻す
      </button>
    </section>
  );
}

const distances = [
  ["full", "全身"],
  ["waist", "上半身"],
  ["head", "顔"],
] as const;
const details = (plana: boolean) =>
  [
    [
      "顔と髪",
      [
        ["inspect", "顔の確認"],
        ...(plana
          ? ([
              ["eyes", "目元"],
              ["band", "リボン"],
            ] as const)
          : []),
        ["temple", "横髪"],
        ["rear", "後ろ髪"],
      ],
    ],
    [
      "右手",
      [
        ["R-palm", "手のひら"],
        ["R-back", "手の甲"],
        ["R-tips", "指先"],
      ],
    ],
    [
      "左手",
      [
        ["L-palm", "手のひら"],
        ["L-back", "手の甲"],
        ["L-tips", "指先"],
      ],
    ],
    [
      "衣装と足元",
      [
        ["skirt", "スカート"],
        ["knees", "膝"],
        ["shoes", "靴"],
      ],
    ],
    [
      "傘・立ち絵",
      [
        ["whole", "傘全体"],
        ["hold", "両手"],
        ["stock", "柄"],
        ["canopy", "裏地"],
        ["tip", "先端"],
        plana ? (["mark", "刻印"] as const) : (["whale", "クジラ"] as const),
      ],
    ],
  ] as const;

export function CameraPanel({ arona }: { readonly arona: Arona }) {
  const { viewer, frame, settings } = arona;
  function viewButton([key, label]: readonly [View, string]) {
    return (
      <button
        key={key}
        type="button"
        aria-pressed={settings.view === key}
        onClick={() => {
          frame(key);
          closePopover("camera");
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <section className={styles.panel} id="camera" aria-labelledby="camera-label" popover="auto">
      <PanelTitle id="camera" title="カメラ" />
      <div className={styles.viewGrid}>{distances.map(viewButton)}</div>
      <h3>向き</h3>
      <div className={styles.viewGrid}>
        {[-90, -45, 0, 45, 90, 180].map((angle) => (
          <button key={angle} type="button" onClick={() => viewer.current?.angle(angle)}>
            {angle === 0 ? "正面" : angle === 180 ? "背面" : angle + "°"}
          </button>
        ))}
      </div>
      {arona.advanced &&
        details(arona.model === "plana").map(([title, buttons]) => (
          <div key={title}>
            <h3>{title}</h3>
            <div className={styles.viewGrid}>{buttons.map(viewButton)}</div>
          </div>
        ))}
    </section>
  );
}
