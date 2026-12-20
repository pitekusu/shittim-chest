import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { getMemorialMemory } from "../api/memorial";
import type { MemorialMemoryResponse, MemorialStateResponse } from "../api/types";
import { useAuthenticationRecovery } from "../hooks/useAuthenticationRecovery";
import { memorialActionMessage } from "../hooks/useMemorialController";
import { formatCompletedDateTime, revisionDateParts } from "../lib/dateTime";
import { memorialParticipants } from "../lib/memorialParticipants";
import common from "../styles/memorial.module.css";
import styles from "../styles/memorialGallery.module.css";
import { ArchiveSeal } from "./Brand";
import { MemorialHistory } from "./MemorialHistory";
import { MemorialIcon } from "./MemorialIcon";

function MemoryArtwork({
  memory,
  onRetryMemory,
}: {
  readonly memory: MemorialMemoryResponse;
  readonly onRetryMemory: () => Promise<boolean>;
}): React.JSX.Element {
  const [imageFailed, setImageFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [imageAttempt, setImageAttempt] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<unknown>(null);
  const mounted = useRef(true);
  useAuthenticationRecovery(downloadError);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const downloadImage = async () => {
    setDownloading(true);
    setDownloadError(null);
    try {
      // Refresh the owner-authorized URL; a displayed image can outlive its signature.
      const freshMemory = await getMemorialMemory(memory);
      if (!mounted.current) return;
      const link = document.createElement("a");
      link.href = freshMemory.image.url;
      link.download = `the-shittim-chest-memorial-${memory.cycle}.png`;
      link.rel = "noreferrer";
      link.setAttribute("referrerpolicy", "no-referrer");
      document.body.append(link);
      link.click();
      link.remove();
    } catch (error) {
      if (mounted.current) setDownloadError(error);
    } finally {
      if (mounted.current) setDownloading(false);
    }
  };

  const retryImage = async () => {
    setRetrying(true);
    try {
      if (await onRetryMemory()) {
        setImageAttempt((attempt) => attempt + 1);
        setImageFailed(false);
      }
    } finally {
      setRetrying(false);
    }
  };

  const zoom = useRef<HTMLDialogElement>(null);
  const expand = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  return (
    <figure className={styles.art}>
      {imageFailed ? (
        <div className={styles.missing} role="alert" aria-busy={retrying}>
          <p>
            画像を読み込めませんでした。通信状態や画像URLの有効期限を確認するため、再取得してください。
          </p>
          <button
            className={common.outline}
            type="button"
            disabled={retrying}
            onClick={() => void retryImage()}
          >
            {retrying ? "画像を再取得しています" : "画像を再取得"}
          </button>
          <p>完成した画像だけを読み直します。再生成は行いません。</p>
        </div>
      ) : (
        <div className={styles.matte}>
          <img
            key={imageAttempt}
            src={memory.image.url}
            width={memory.image.width}
            height={memory.image.height}
            alt={memory.image.alt}
            aria-describedby="memorial-inscription"
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
          />
          <span id="memorial-inscription" hidden>
            THE SHITTIM CHEST、{formatCompletedDateTime(memory.unlockedAt)} 達成
          </span>
        </div>
      )}
      <figcaption>
        {!imageFailed && (
          <button
            ref={expand}
            className={common.quiet}
            type="button"
            aria-haspopup="dialog"
            onClick={() => {
              setExpanded(true);
              zoom.current?.showModal();
            }}
          >
            <MemorialIcon kind="expand" />
            拡大
          </button>
        )}
        <button
          className={common.primary}
          type="button"
          disabled={downloading || retrying}
          onClick={() => void downloadImage()}
        >
          <MemorialIcon kind="save" />
          {downloading ? "保存を準備しています" : "記念画像を保存"}
        </button>
      </figcaption>
      {downloadError !== null && (
        <p className={common.actionError} role="alert">
          {memorialActionMessage(downloadError)}
        </p>
      )}
      <dialog
        ref={zoom}
        className={styles.zoom}
        aria-label="記念画像の拡大表示"
        onClose={() => {
          setExpanded(false);
          expand.current?.focus({ preventScroll: true });
        }}
      >
        <header>
          <span>
            {memory.cycle}回目　{memorialParticipants[memory.participant].name}
          </span>
          <button type="button" className={common.quiet} onClick={() => zoom.current?.close()}>
            <MemorialIcon kind="close" />
            閉じる
          </button>
        </header>
        {expanded && (
          <img
            src={memory.image.url}
            alt={memory.image.alt}
            referrerPolicy="no-referrer"
            aria-describedby="memorial-inscription"
            onError={() => {
              zoom.current?.close();
              setImageFailed(true);
            }}
          />
        )}
      </dialog>
    </figure>
  );
}

function Narrative({ text }: { readonly text: string }) {
  // 2つの改行だけを段落にする。その他の改行・空白はそのまま表示し、コピー時にも保つ。
  const parts = text.split(/(?<!\n)\n\n(?!\n)/u);
  return (
    <div className={styles.prose}>
      {parts.map((part, i) => (
        <p key={i}>{part}</p>
      ))}
    </div>
  );
}

export function MemorialGallery({
  state,
  selectedCycle,
  onSelect,
  memory,
  memoryError,
  memoryUpdatedAt,
  onRetryMemory,
}: {
  readonly state: MemorialStateResponse;
  readonly selectedCycle: number | null;
  readonly onSelect: (cycle: number) => void;
  readonly memory: MemorialMemoryResponse | undefined;
  readonly memoryError: unknown;
  readonly memoryUpdatedAt: number;
  readonly onRetryMemory: () => Promise<boolean>;
}): React.JSX.Element | null {
  const { memories } = state;
  const current = memories.find((item) => item.cycle === selectedCycle) ?? memories.at(-1)!;
  const index = memories.indexOf(current);
  const person = memorialParticipants[current.participant];
  const { month, day, time } = revisionDateParts(current.generatedAt);
  const gallery = useRef<HTMLElement>(null);
  const reading = useRef(false);
  useLayoutEffect(() => {
    if (!reading.current) return;
    reading.current = false;
    const el = gallery.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (el.getBoundingClientRect().top < 0)
      el.scrollIntoView({ block: "start", behavior: "instant" });
  }, [current.cycle]);
  const choose = (cycle: number) => {
    if (cycle === current.cycle) return;
    reading.current = true;
    onSelect(cycle);
  };
  function neighbor(delta: -1 | 1) {
    const other = memories[index + delta];
    if (!other) return null;
    return (
      <button className={common.quiet} type="button" onClick={() => choose(other.cycle)}>
        {delta < 0 && <MemorialIcon kind="past" />}
        <span>
          <span className={common.sr}>{delta < 0 ? "前の思い出、" : "次の思い出、"}</span>
          {other.cycle}回目　{memorialParticipants[other.participant].name}
        </span>
        {delta > 0 && <MemorialIcon kind="next" />}
      </button>
    );
  }
  const failure = memoryError != null && (
    <div className={common.refreshError} role="alert">
      <p>{memorialActionMessage(memoryError)}</p>
      <button type="button" className={common.outline} onClick={() => void onRetryMemory()}>
        もう一度読み込む
      </button>
    </div>
  );
  return (
    <section
      ref={gallery}
      className={styles.history}
      tabIndex={-1}
      aria-label={current.cycle + "回目、" + person.name + "との思い出"}
      data-tone={person.color}
    >
      {memory && failure}
      <article className={styles.spread}>
        <div className={styles.collection}>
          {memory ? (
            <MemoryArtwork
              key={`${memory.cycle}:${memory.image.url}:${memoryUpdatedAt}`}
              memory={memory}
              onRetryMemory={onRetryMemory}
            />
          ) : (
            <div className={styles.loading}>
              {failure || <output>思い出を読み込んでいます。</output>}
            </div>
          )}
          <MemorialHistory memories={memories} current={current} onSelect={choose} />
        </div>
        <div className={styles.letter}>
          <header className={styles.address}>
            <h2>
              {person.name}
              <wbr />
              からの手紙
            </h2>
            <p>
              <span>{current.cycle}回目</span>
              <time dateTime={current.generatedAt}>
                <span>
                  {month}
                  {day}
                </span>{" "}
                <span>{time}（日本時間）完成</span>
              </time>
            </p>
          </header>
          {memory && (
            <>
              <Narrative text={memory.narrative} />
              <footer className={styles.signature}>
                <span />
                <ArchiveSeal className={styles.seal} />
              </footer>
            </>
          )}
          {memories.length > 1 && (
            <nav className={styles.adjacent} aria-label="前後の思い出">
              {neighbor(-1)}
              {neighbor(1)}
            </nav>
          )}
        </div>
      </article>
    </section>
  );
}
