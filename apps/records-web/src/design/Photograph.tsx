import { useEffect, useId, useRef, useState } from "react";

import styles from "./evolution.module.css";
import guide from "./guide.module.css";

interface Photo {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly alt: string;
  readonly title: string;
}

export function Photograph({ src, width, height, alt, title }: Photo) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [actual, setActual] = useState(false);
  const label = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    // ブラウザー標準の先読みだけだと長い年表の原寸画像まで初期表示で取得される。
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          observer.disconnect();
          setNear(true);
        }
      },
      { rootMargin: "360px" },
    );
    observer.observe(trigger.current!);
    return () => observer.disconnect();
  }, []);
  const picture = (
    <img src={src} alt={alt} width={width} height={height} loading="lazy" decoding="async" />
  );
  return (
    <>
      <button
        type="button"
        className={styles.zoom}
        aria-haspopup="dialog"
        ref={trigger}
        aria-labelledby={label}
        aria-describedby={label + "-detail"}
        onClick={() => {
          setNear(true);
          dialog.current?.showModal();
        }}
      >
        {near ? (
          picture
        ) : (
          <i
            aria-hidden="true"
            style={{ aspectRatio: "var(--photo-ratio," + width + " / " + height + ")" }}
          />
        )}
        <span id={label}>
          {title}
          <span>拡大</span>
        </span>
      </button>
      <span hidden id={label + "-detail"}>
        {alt}
      </span>
      <dialog
        className={styles.viewer}
        ref={dialog}
        aria-label={title}
        onClose={() => setActual(false)}
        closedby="any"
      >
        <div className={guide.dialogTitle}>
          <strong>{title}</strong>
          <div className={guide.controls}>
            <button type="button" className={guide.textButton} onClick={() => setActual(!actual)}>
              {actual ? "全体を見る" : "原寸で見る"}
            </button>
            <button type="button" className={guide.button} onClick={() => dialog.current?.close()}>
              閉じる
            </button>
          </div>
        </div>
        <section
          className={styles.viewport}
          data-actual={actual}
          aria-label={actual ? "原寸の画像。スクロールできます" : "画像の全体"}
        >
          {near && picture}
        </section>
      </dialog>
    </>
  );
}
