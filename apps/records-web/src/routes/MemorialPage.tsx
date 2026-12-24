import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { RecordsApiError } from "../api/http";
import type { MemorialStateResponse, RequesterSummary } from "../api/types";
import { MemorialGallery } from "../components/MemorialGallery";
import { MemorialIcon } from "../components/MemorialIcon";
import { ErrorPanel } from "../components/ErrorPanel";
import { MemorialLetter } from "../components/MemorialLetter";
import { MemorialEntryTransition } from "../components/MemorialEntryTransition";
import { memorialParticipants as participants } from "../lib/memorialParticipants";
import {
  memorialActionMessage,
  useMemorialController,
  type LocalProgress,
} from "../hooks/useMemorialController";
import { participantPortraits } from "../lib/victoryPortrait";
import { revisionDateParts } from "../lib/dateTime";
import styles from "../styles/memorial.module.css";
import routeStyles from "../styles/routeMotion.module.css";

function UnlockedDate({ value }: { readonly value: string }) {
  const { month, day, time } = revisionDateParts(value);
  return (
    <p className={styles.date}>
      <time dateTime={value}>
        <span>
          {month}
          {day}
        </span>{" "}
        <span>{time} 解放</span>
      </time>
    </p>
  );
}

const GENERATION_STEPS = ["画像確認", "生成受付", "思い出生成", "完成"] as const;

function SelectedImagePreview({ file }: { readonly file: File }): React.JSX.Element {
  const [preview, setPreview] = useState<{ readonly file: File; readonly url: string } | null>(
    null,
  );
  const [failedFile, setFailedFile] = useState<File | null>(null);

  useEffect(() => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") setPreview({ file, url: reader.result });
      else setFailedFile(file);
    };
    reader.onerror = () => setFailedFile(file);
    reader.readAsDataURL(file);
    return () => {
      reader.onload = null;
      reader.onerror = null;
      if (reader.readyState === FileReader.LOADING) reader.abort();
    };
  }, [file]);

  if (failedFile === file) return <small>画像のプレビューを表示できません。</small>;
  if (preview?.file !== file) return <small>プレビューを読み込んでいます。</small>;
  return (
    <img
      src={preview.url}
      width={160}
      height={160}
      alt="選択した画像のプレビュー"
      onError={() => setFailedFile(file)}
    />
  );
}

function MemorialProgress({
  state,
  localProgress,
}: {
  readonly state: MemorialStateResponse["state"];
  readonly localProgress: LocalProgress;
}): React.JSX.Element | null {
  const stage =
    localProgress === "hashing" || localProgress === "uploading"
      ? 1
      : localProgress === "queueing"
        ? 2
        : state === "queued"
          ? 2
          : state === "generating"
            ? 3
            : 0;
  if (stage === 0) return null;
  const message =
    localProgress === "hashing"
      ? "画像を安全に確認しています"
      : localProgress === "uploading"
        ? "画像を一時保管しています"
        : localProgress === "queueing" || state === "queued"
          ? "メモリアル生成を受け付けました"
          : "ふたりの思い出をつくっています";
  return (
    <section className={styles.progress}>
      <div aria-live="polite">
        <h2>{message}</h2>
        <p>
          生成には<strong>3分程度</strong>かかります。状況により前後します。
        </p>
        <progress
          className={styles.sr}
          aria-label="メモリアル生成の進捗"
          aria-valuetext={`${stage} / 4 工程：${message}`}
        />
      </div>
      <ol aria-label="生成の工程">
        {GENERATION_STEPS.map((label, index) => (
          <li
            key={label}
            data-done={stage > index + 1 || undefined}
            aria-current={stage === index + 1 ? "step" : undefined}
          >
            <span aria-hidden="true">
              {stage > index + 1 ? <MemorialIcon kind="check" /> : index + 1}
            </span>
            {label}
            <span className={styles.sr}>
              {stage > index + 1 ? "（完了）" : stage === index + 1 ? "（進行中）" : "（待機）"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function ConfirmationDialog({
  kind,
  participantName,
  cycle,
  completionFocusRef,
  pointerInitiated,
  confirmDisabled,
  onCancel,
  onConfirm,
}: {
  readonly kind: "generate" | "reset";
  readonly participantName?: string;
  readonly cycle: number;
  readonly completionFocusRef: React.RefObject<HTMLHeadingElement | null>;
  readonly pointerInitiated: boolean;
  readonly confirmDisabled: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): React.JSX.Element {
  const generate = kind === "generate";
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelActionRef = useRef<HTMLButtonElement>(null);
  const confirmedRef = useRef(false);

  useEffect(() => {
    const element = dialogRef.current;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const completionFocus = completionFocusRef.current;
    if (element === null) return;
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
    cancelActionRef.current?.focus();
    return () => {
      if (element.open && typeof element.close === "function") element.close();
      const triggerIsUsable =
        previousFocus !== null &&
        previousFocus.isConnected &&
        !(previousFocus instanceof HTMLButtonElement && previousFocus.disabled);
      const focusTarget =
        !confirmedRef.current && triggerIsUsable ? previousFocus : completionFocus;
      focusTarget?.focus();
    };
  }, [completionFocusRef]);

  return (
    <dialog
      ref={dialogRef}
      className={styles.modal}
      data-pointer-initiated={pointerInitiated}
      aria-labelledby={`${kind}-dialog-title`}
      data-action={kind}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <h2 id={`${kind}-dialog-title`}>
        {generate ? `${participantName}との思い出を生成しますか？` : "親愛度をリセットしますか？"}
      </h2>
      {generate ? (
        <>
          <p>選んだ画像を記念画像の生成に使います。</p>
          <p>
            {cycle}回目に生成できるのは<strong>一度だけ</strong>です。画像は後から変更できません。
          </p>
        </>
      ) : (
        <>
          <p>
            3人の親愛度をすべて<strong>500点</strong>に戻します。これまでの思い出は残ります。
          </p>
          <p>次の生成には、もう一度誰かとの親愛度を1,000点にする必要があります。</p>
        </>
      )}
      <footer>
        <button ref={cancelActionRef} className={styles.outline} type="button" onClick={onCancel}>
          キャンセル
        </button>
        <button
          className={styles.primary}
          type="button"
          disabled={confirmDisabled}
          onClick={() => {
            confirmedRef.current = true;
            onConfirm();
          }}
        >
          {generate ? "一度だけ生成する" : "500点にリセット"}
        </button>
      </footer>
    </dialog>
  );
}

function ResetCompletedDialog({
  completionFocusRef,
  onDismiss,
}: {
  readonly completionFocusRef: React.RefObject<HTMLHeadingElement | null>;
  readonly onDismiss: () => void;
}): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dismissRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = dialogRef.current;
    const heading = completionFocusRef.current;
    if (element === null) return;
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
    dismissRef.current?.focus();
    return () => {
      if (element.open && typeof element.close === "function") element.close();
      heading?.focus();
    };
  }, [completionFocusRef]);

  return (
    <dialog
      ref={dialogRef}
      className={styles.modal}
      aria-labelledby="reset-completed-title"
      aria-describedby="reset-completed-message"
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
    >
      <h2 id="reset-completed-title">親愛度をリセットしました</h2>
      <p id="reset-completed-message">3人の親愛度が500点に戻りました。</p>
      <footer>
        <button ref={dismissRef} className={styles.primary} type="button" onClick={onDismiss}>
          閉じる
        </button>
      </footer>
    </dialog>
  );
}

export default function MemorialPage({
  csrfToken,
  requester,
  onCovered,
}: {
  readonly csrfToken: string;
  readonly requester: RequesterSummary;
  readonly onCovered?: () => void;
}): React.JSX.Element {
  const [entryPending, setEntryPending] = useState(true);
  const [showEarlier, setShowEarlier] = useState(false);
  const pageHeadingRef = useRef<HTMLHeadingElement>(null);
  const entryErrorRef = useRef<HTMLDivElement>(null);
  const {
    stateQuery,
    cancelStateRefresh,
    memoryQuery,
    selectedFile,
    selectedFileSize,
    fileError,
    actionError,
    dragging,
    setDragging,
    dialog,
    localProgress,
    selectedCycle,
    setSelectedCycle,
    generationAttempt,
    fileInputRef,
    busy,
    canSelectFile,
    actionsBlocked,
    chooseFile,
    openConfirmation,
    cancelConfirmation,
    confirmGeneration,
    confirmReset,
    resetCompleted,
    dismissResetCompleted,
    discardAttempt,
    retryAttempt,
    resumeGeneration,
  } = useMemorialController(csrfToken, showEarlier);
  const state = stateQuery.data;
  const participant = state?.unlockedParticipant ? participants[state.unlockedParticipant] : null;

  const previouslyOpened = state !== undefined && state.resetCount > 0;
  const canEnter = state !== undefined && (state.state !== "locked" || previouslyOpened);
  const entering = entryPending && (stateQuery.isLoading || canEnter);
  useLayoutEffect(() => {
    if (entering) return;
    // A failed or locked lookup has no opening animation to release the previous page.
    onCovered?.();
    (pageHeadingRef.current ?? entryErrorRef.current?.querySelector("h1"))?.focus();
  }, [entering, onCovered]);
  const entry = entering && (
    <MemorialEntryTransition
      checking={!canEnter}
      onCovered={onCovered}
      onCancelCheck={cancelStateRefresh}
      requesterName={requester.displayName}
      tone={participant?.color}
      participantName={participant?.name}
      onComplete={() => setEntryPending(false)}
    />
  );
  if (entering && (onCovered || !state)) return <>{entry}</>;
  if (state === undefined) {
    const error = stateQuery.error instanceof RecordsApiError ? stateQuery.error : undefined;
    const cancelled = stateQuery.fetchStatus === "idle" && stateQuery.isPending;
    return (
      <div className={styles.openError} ref={entryErrorRef}>
        <ErrorPanel
          title={cancelled ? "入室の確認を中断しました" : "メモリアルロビーを開けません"}
          message={
            cancelled
              ? "入室するには、もう一度お試しください。"
              : (error?.message ?? "通信状態を確認して、もう一度お試しください。")
          }
          requestId={error?.requestId}
          onRetry={() => void stateQuery.refetch()}
        />
      </div>
    );
  }

  const gallery = state.memories.length > 0 && (
    <MemorialGallery
      state={state}
      requesterName={requester.displayName}
      selectedCycle={selectedCycle}
      onSelect={setSelectedCycle}
      memory={memoryQuery.data}
      memoryError={memoryQuery.error}
      memoryUpdatedAt={memoryQuery.dataUpdatedAt}
      onRetryMemory={async () => (await memoryQuery.refetch()).isSuccess}
    />
  );
  const lobby = (
    <div
      className={`${routeStyles.routeContent} ${styles.lobby}`}
      data-route-motion-ready=""
      inert={entering}
    >
      <header className={styles.heading}>
        <h1 ref={pageHeadingRef} tabIndex={-1}>
          メモリアル
          <wbr />
          ロビー
        </h1>
        <div className={styles.private}>
          <div>
            <MemorialIcon kind="lock" />
            <bdi>{requester.displayName}</bdi>
          </div>
          <span>本人のみ閲覧可</span>
        </div>
      </header>
      {stateQuery.isError && (
        <div className={styles.refreshError} role="alert">
          <div>
            <strong>最新の状態を確認できませんでした</strong>
            <p>{memorialActionMessage(stateQuery.error)}</p>
            <p>状態を確認できるまで、生成と親愛度のリセットは利用できません。</p>
          </div>
          <button
            className={styles.outline}
            type="button"
            disabled={stateQuery.isFetching}
            onClick={() => void stateQuery.refetch()}
          >
            {stateQuery.isFetching ? "状態を確認しています" : "最新の状態を確認"}
          </button>
        </div>
      )}

      {state.state === "locked" ? (
        <section
          className={previouslyOpened ? styles.returning : styles.locked}
          aria-labelledby="memorial-locked-title"
        >
          {!previouslyOpened && (
            <div className={styles.pocket}>
              <MemorialLetter />
            </div>
          )}
          <div className={!previouslyOpened ? styles.explanation : undefined}>
            {!previouslyOpened && (
              <p className={styles.eyebrow}>
                <MemorialIcon kind="lock" />
                {state.cycle}回目
              </p>
            )}
            <h2 id="memorial-locked-title">
              {previouslyOpened ? (
                <>
                  <MemorialIcon kind="lock" />
                  {state.cycle}回目の解放条件
                </>
              ) : (
                <>
                  メモリアルロビーは
                  <wbr />
                  未解放です
                </>
              )}
            </h2>
            {!previouslyOpened && (
              <p>
                3人のうち誰か1人との親愛度が<strong>1,000点</strong>
                に達すると、ふたりの記念画像と手紙をつくれます。
              </p>
            )}
          </div>
          {previouslyOpened && (
            <p>
              誰か1人との親愛度が再び<strong>1,000点</strong>に達すると、新しい思い出をつくれます。
            </p>
          )}
        </section>
      ) : (
        state.state !== "ready" &&
        participant &&
        state.unlockedParticipant && (
          <div className={styles.studio} data-tone={participant.color}>
            <section className={styles.subject} aria-labelledby="memorial-unlock-title">
              <div className={styles.portrait}>
                <img
                  src={participantPortraits[state.unlockedParticipant].url ?? undefined}
                  width="256"
                  height="256"
                  alt=""
                />
              </div>
              <div className={styles.identity}>
                <p className={styles.eyebrow}>
                  <span>{state.cycle}回目</span>親愛度 1,000点
                </p>
                <h2 id="memorial-unlock-title">{participant.name}との思い出</h2>
                {state.unlockedAt && <UnlockedDate value={state.unlockedAt} />}
              </div>
            </section>
            <div className={styles.actions}>
              <MemorialProgress state={state.state} localProgress={localProgress} />
              {state.state === "queued" && (
                <section className={styles.recovery} aria-label="生成受付の再送">
                  <p>生成が始まらない場合は、同じ依頼を再送できます。作品は増えません。</p>
                  <button
                    className={styles.outline}
                    type="button"
                    disabled={actionsBlocked}
                    onClick={() => resumeGeneration("queued")}
                  >
                    生成受付を再送
                  </button>
                </section>
              )}
              {canSelectFile && (
                <section hidden={localProgress !== "idle"} aria-labelledby="memorial-create-title">
                  {state.state === "failed" && generationAttempt === null && (
                    <div className={styles.failed}>
                      <p>前回の生成が完了しませんでした。再開するか、画像を選び直してください。</p>
                      <button
                        type="button"
                        className={styles.outline}
                        disabled={busy || actionsBlocked}
                        onClick={() => resumeGeneration("failed")}
                      >
                        前回の生成を再開
                      </button>
                    </div>
                  )}
                  <h2 id="memorial-create-title">ふたりの一枚をつくる</h2>
                  <p className={styles.instructions}>
                    あなたの写真かアバターを1枚選んでください。
                    <wbr />
                    {state.state === "failed" ? (
                      <>
                        この回で完成できるのは<strong>1作品</strong>です。
                      </>
                    ) : (
                      <>
                        生成は<strong>一度だけ</strong>です。
                      </>
                    )}
                  </p>
                  <input
                    ref={fileInputRef}
                    hidden
                    type="file"
                    aria-label="メモリアル用の画像を選択"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={busy || !canSelectFile || generationAttempt !== null}
                    onChange={(event) => chooseFile(event.currentTarget.files?.[0])}
                  />
                  <button
                    type="button"
                    className={styles.picker}
                    data-dragging={dragging}
                    data-chosen={selectedFile !== null || undefined}
                    aria-describedby={fileError ? "file-error file-types" : "file-types"}
                    disabled={busy || !canSelectFile || generationAttempt !== null}
                    onClick={() => {
                      if (!busy && canSelectFile && generationAttempt === null)
                        fileInputRef.current?.click();
                    }}
                    onDragEnter={(event) => {
                      event.preventDefault();
                      setDragging(true);
                    }}
                    onDragOver={(event) => event.preventDefault()}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDragging(false);
                      const droppedFile = event.dataTransfer.files[0];
                      if (
                        droppedFile !== undefined &&
                        !busy &&
                        canSelectFile &&
                        generationAttempt === null
                      ) {
                        if (fileInputRef.current !== null) fileInputRef.current.value = "";
                        chooseFile(droppedFile);
                      }
                    }}
                  >
                    {selectedFile ? (
                      <SelectedImagePreview file={selectedFile} />
                    ) : (
                      <svg
                        viewBox="0 0 64 54"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M12 42 3 39 13 3l33 9" />
                        <path d="M45 16H14v34h44V31M14 42l14-14 12 12 6-6 12 12" />
                        <circle cx="37" cy="25" r="2" />
                        <path d="M54 8v16m-8-8h16" />
                      </svg>
                    )}
                    <span>
                      <strong>
                        {selectedFile ? <bdi>{selectedFile.name}</bdi> : "画像を選択"}
                      </strong>
                      {selectedFile ? (
                        <small>{selectedFileSize}</small>
                      ) : (
                        <small className={styles.hint}>またはここにドロップ</small>
                      )}
                    </span>
                    {selectedFile && <span className={styles.change}>画像を変更</span>}
                  </button>
                  <p className={styles.spec} id="file-types">
                    JPEG・PNG・WebP<span>最大10 MiB</span>
                  </p>
                  {fileError && (
                    <p id="file-error" className={styles.actionError} role="alert">
                      {fileError}
                    </p>
                  )}
                  <div className={styles.decision}>
                    <p>選んだ画像の原本は生成後に削除されます。</p>
                    {generationAttempt ? (
                      <div className={styles.retryActions}>
                        <button
                          className={styles.outline}
                          type="button"
                          disabled={busy}
                          onClick={discardAttempt}
                        >
                          画像を選び直す
                        </button>
                        <button
                          className={styles.primary}
                          type="button"
                          disabled={busy || actionsBlocked}
                          onClick={retryAttempt}
                        >
                          {generationAttempt.uploaded
                            ? "生成受付を再試行"
                            : generationAttempt.ticket
                              ? "画像アップロードを再試行"
                              : "生成準備を再試行"}
                        </button>
                      </div>
                    ) : (
                      <button
                        className={styles.primary}
                        type="button"
                        disabled={selectedFile === null || busy || !canSelectFile || actionsBlocked}
                        onClick={(event) => openConfirmation("generate", event.detail > 0)}
                      >
                        生成前の確認に進む
                        <MemorialIcon kind="next" />
                      </button>
                    )}
                  </div>
                  {state.state === "unlocked" &&
                    state.uploadReady &&
                    generationAttempt === null &&
                    selectedFile === null && (
                      <button
                        className={styles.outline + " " + styles.retryButton}
                        type="button"
                        disabled={busy || actionsBlocked}
                        onClick={() => resumeGeneration("unlocked")}
                      >
                        準備済みの画像で生成を続ける
                      </button>
                    )}
                </section>
              )}
            </div>
          </div>
        )
      )}
      {actionError && (
        <p className={styles.actionError} role="alert">
          {actionError}
        </p>
      )}
      {state.state === "ready" && <output className={styles.sr}>メモリアルが完成しました</output>}
      {state.state === "ready" || state.state === "locked"
        ? gallery
        : state.memories.length > 0 && (
            <details
              className={styles.earlier}
              open={showEarlier}
              onToggle={(e) => setShowEarlier(e.currentTarget.open)}
            >
              <summary>
                <strong>これまでの思い出</strong>
                <span>全{state.memories.length}件</span>
                <MemorialIcon kind="down" />
              </summary>
              {showEarlier && gallery}
            </details>
          )}

      {state.state !== "locked" && state.state !== "queued" && state.state !== "generating" && (
        <section className={styles.reset} aria-labelledby="memorial-reset-title">
          <div>
            <h2 id="memorial-reset-title">新しい思い出をはじめる</h2>
            <p>3人の親愛度を500点に戻します。これまでの思い出は残ります。</p>
          </div>
          <div className={styles.resetAction}>
            {state.state !== "ready" && (
              <p id="reset-after-completion">作品の完成後にリセットできます。</p>
            )}
            <button
              className={styles.outline}
              type="button"
              aria-describedby={state.state !== "ready" ? "reset-after-completion" : undefined}
              disabled={busy || state.state !== "ready" || actionsBlocked}
              onClick={(event) => openConfirmation("reset", event.detail > 0)}
            >
              親愛度をリセット
            </button>
          </div>
        </section>
      )}

      {dialog?.kind === "generate" && participant && selectedFile && (
        <ConfirmationDialog
          cycle={state.cycle}
          kind="generate"
          participantName={participant.name}
          completionFocusRef={pageHeadingRef}
          pointerInitiated={dialog.pointerInitiated}
          confirmDisabled={actionsBlocked}
          onCancel={cancelConfirmation}
          onConfirm={confirmGeneration}
        />
      )}
      {dialog?.kind === "reset" && state.state === "ready" && (
        <ConfirmationDialog
          cycle={state.cycle}
          kind="reset"
          completionFocusRef={pageHeadingRef}
          pointerInitiated={dialog.pointerInitiated}
          confirmDisabled={actionsBlocked}
          onCancel={cancelConfirmation}
          onConfirm={confirmReset}
        />
      )}
      {resetCompleted && (
        <ResetCompletedDialog
          completionFocusRef={pageHeadingRef}
          onDismiss={dismissResetCompleted}
        />
      )}
    </div>
  );
  return (
    <>
      {entry}
      {lobby}
    </>
  );
}
