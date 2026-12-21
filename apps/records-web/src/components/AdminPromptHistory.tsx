import { useEffect, useId, useMemo, useRef, type RefObject } from "react";

import { RecordsApiError } from "../api/http";
import type { AdminRevisionSummary } from "../api/types";
import { isRevisionConflict, type AdminPromptEditor } from "../hooks/useAdminPromptEditor";
import { formatCompletedDateTime, revisionDateParts } from "../lib/dateTime";
import styles from "../styles/prompts.module.css";
import { AdminPanelState as PanelState } from "./AdminPanelState";
import { PromptComparison, SystemConfirmation } from "./PromptComparison";

function historyError(error: unknown) {
  return error instanceof RecordsApiError ? error.message : "通信状態を確認してください。";
}

function RevisionRow({
  item,
  date,
  showMonth,
  current,
  selected,
  pending,
  canWrite,
  onReview,
}: {
  readonly item: AdminRevisionSummary;
  readonly date: ReturnType<typeof revisionDateParts>;
  readonly showMonth: boolean;
  readonly current: boolean;
  readonly selected: boolean;
  readonly pending: boolean;
  readonly canWrite: boolean;
  readonly onReview: (button: HTMLButtonElement, target: string, restore: boolean) => void;
}) {
  const dateId = useId();
  return (
    <li>
      {showMonth && <h3 className={styles.month}>{date.month}</h3>}
      <div className={styles.record} data-selected={selected || undefined}>
        <details className={styles.metadata}>
          <summary>
            <time dateTime={item.createdAt} aria-label={date.full}>
              <span>{date.day}</span>
              <span>{date.time}</span>
            </time>
            <span className={styles.actionKind}>
              {item.action === "rollback" ? "復元版" : "更新"}
            </span>
          </summary>
          <dl>
            <dt>版ID</dt>
            <dd>
              <strong>{item.revision}</strong>
            </dd>
            <dt>元の版</dt>
            <dd>{item.sourceRevision ?? item.baseRevision ?? "既存設定"}</dd>
            <dt>チェックサム（先頭12桁）</dt>
            <dd>{item.checksum.slice(0, 12)}</dd>
          </dl>
        </details>
        {current ? (
          <span className={styles.current}>現在の版</span>
        ) : (
          <div className={styles.links}>
            <span hidden id={dateId}>
              {date.full}
            </span>
            <button
              type="button"
              aria-pressed={selected}
              aria-describedby={dateId}
              disabled={pending}
              onClick={(event) => onReview(event.currentTarget, item.revision, false)}
            >
              変更点を見る
            </button>
            {canWrite && (
              <button
                type="button"
                aria-describedby={dateId}
                disabled={pending}
                onClick={(event) => onReview(event.currentTarget, item.revision, true)}
              >
                復元
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function showSection(heading: HTMLHeadingElement | null, cancel?: HTMLButtonElement | null) {
  // Leave destructive confirmation on the safe action without scrolling past
  // the warning. Longer confirmations start at the required text comparison.
  (cancel ?? heading)?.focus({ preventScroll: true });
  heading?.scrollIntoView?.({ block: "start", behavior: "instant" });
  cancel?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
}

export function AdminPromptHistory({
  dialog,
  editor,
  canWrite,
}: {
  readonly dialog: RefObject<HTMLDialogElement | null>;
  readonly editor: AdminPromptEditor;
  readonly canWrite: boolean;
}) {
  const {
    prompts,
    revisions,
    revision,
    selectedRevision,
    selectRevision,
    rollbackTarget,
    rollbackConfirmation,
    setRollbackConfirmation,
    rollbackMutation,
    canRollback,
    rollbackSameContent,
    rollbackSystemChanged,
    selectedIsCurrent,
    startRollback,
    cancelRollback,
    closeRevision,
    changedPrompts,
  } = editor;
  const trigger = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const restoreHeading = useRef<HTMLHeadingElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const comparing = selectedRevision !== null;
  const confirming =
    rollbackTarget !== null &&
    revision.data?.revision === rollbackTarget &&
    prompts.data !== undefined;
  const focusCancel =
    confirming && changedPrompts.length > 0 && !rollbackSystemChanged && !rollbackSameContent;
  const timeline = useMemo(
    () =>
      revisions.data?.pages.flatMap((page) =>
        page.items.map((item) => ({
          item,
          date: revisionDateParts(item.createdAt),
        })),
      ) ?? [],
    [revisions.data],
  );

  useEffect(() => {
    if (!dialog.current?.open) return;
    if (selectedRevision !== null) {
      showSection(
        confirming ? restoreHeading.current : heading.current,
        focusCancel ? cancel.current : null,
      );
    } else if (trigger.current) {
      const origin = trigger.current;
      trigger.current = null;
      if (origin.isConnected) origin.focus();
      else close.current?.focus();
    }
  }, [dialog, selectedRevision, confirming, focusCancel]);

  function review(button: HTMLButtonElement, target: string, restore: boolean) {
    trigger.current = button;
    if (restore) startRollback(target);
    else selectRevision(target);
    if (selectedRevision === target && confirming === restore) {
      showSection(
        restore ? restoreHeading.current : heading.current,
        focusCancel ? cancel.current : null,
      );
    }
  }

  return (
    <dialog
      ref={dialog}
      className={styles.historyDialog}
      aria-label="変更履歴"
      closedby="any"
      data-comparing={comparing || undefined}
      onClose={(event) => {
        event.currentTarget.scrollTop = 0;
        trigger.current = null;
        closeRevision();
      }}
    >
      <div className={styles.historyTools}>
        {comparing ? (
          <button
            className={styles.back}
            type="button"
            disabled={rollbackMutation.isPending}
            onClick={closeRevision}
          >
            <span aria-hidden="true">←</span>一覧に戻る
          </button>
        ) : (
          <h2>変更履歴</h2>
        )}
        <button
          ref={close}
          className={styles.secondary}
          type="button"
          onClick={() => dialog.current?.close()}
        >
          履歴を閉じる
        </button>
      </div>
      <div className={styles.pages}>
        <section className={styles.history} aria-label="版の一覧">
          {comparing && <h2>変更履歴</h2>}
          <span className={styles.historyMeta}>日本時間</span>
          {revisions.isPending && (
            <PanelState
              busy
              title="履歴を読み込んでいます"
              message="本文は選択した版だけを取得します。"
            />
          )}
          {revisions.isError && (
            <PanelState
              title="履歴を読み込めませんでした"
              message={historyError(revisions.error)}
              onRetry={() => void revisions.refetch()}
            />
          )}
          {!revisions.isPending && !revisions.isError && timeline.length === 0 && (
            <p className={styles.note}>まだ変更履歴はありません。</p>
          )}
          {timeline.length > 0 && (
            <ul className={styles.timeline}>
              {timeline.map(({ item, date }, index) => (
                <RevisionRow
                  key={item.revision}
                  item={item}
                  date={date}
                  showMonth={date.month !== timeline[index - 1]?.date.month}
                  current={item.revision === prompts.data?.activeRevision}
                  selected={item.revision === selectedRevision}
                  pending={rollbackMutation.isPending}
                  canWrite={canWrite}
                  onReview={review}
                />
              ))}
            </ul>
          )}
          {revisions.hasNextPage && (
            <button
              className={styles.secondary}
              type="button"
              disabled={revisions.isFetchingNextPage}
              onClick={() => void revisions.fetchNextPage()}
            >
              {revisions.isFetchingNextPage ? "読み込んでいます" : "さらに履歴を読み込む"}
            </button>
          )}
        </section>

        {selectedRevision !== null && (
          <section className={styles.comparison} aria-labelledby="prompt-revision-detail-title">
            <h2 ref={heading} id="prompt-revision-detail-title" tabIndex={-1}>
              変更点の比較
            </h2>
            {revision.isPending && (
              <PanelState
                busy
                title="本文を読み込んでいます"
                message="選択した版を取得しています。"
              />
            )}
            {revision.isError && (
              <PanelState
                title="選択した版を読み込めませんでした"
                message={historyError(revision.error)}
                onRetry={() => void revision.refetch()}
              />
            )}
            {revision.data !== undefined && prompts.data !== undefined && (
              <>
                <p className={styles.direction}>
                  <span>
                    選択した版
                    <time dateTime={revision.data.createdAt}>
                      {formatCompletedDateTime(revision.data.createdAt)}
                    </time>
                    <code>{selectedRevision}</code>
                  </span>
                  <span aria-hidden="true">→</span>
                  <span>
                    現在の版
                    {prompts.data.createdAt && (
                      <time dateTime={prompts.data.createdAt}>
                        {formatCompletedDateTime(prompts.data.createdAt)}
                      </time>
                    )}
                    <code>{prompts.data.activeRevision ?? "既存設定"}</code>
                  </span>
                </p>
                {changedPrompts.length > 0 && (
                  <p className={styles.note}>未保存の変更は比較に含まれません。</p>
                )}
                <PromptComparison
                  key={selectedRevision}
                  before={revision.data.prompts}
                  after={prompts.data.prompts}
                />
                {canWrite && rollbackTarget === revision.data.revision && (
                  <section className={styles.restore}>
                    <h3 ref={restoreHeading} tabIndex={-1}>
                      新しい版として復元します
                    </h3>
                    <p className={styles.restoreDate}>
                      復元元{" "}
                      <time dateTime={revision.data.createdAt}>
                        {formatCompletedDateTime(revision.data.createdAt)}
                        <span>（日本時間）</span>
                      </time>
                    </p>
                    <p>5つの本文をまとめて保存します。過去の版は書き換えません。</p>
                    {changedPrompts.length > 0 && (
                      <strong id="prompt-restore-warning" role="alert">
                        未保存の変更は失われます。
                      </strong>
                    )}
                    {rollbackSameContent && (
                      <p role="alert">現在の内容と同一のため復元できません。</p>
                    )}
                    {rollbackSystemChanged && (
                      <SystemConfirmation
                        before={prompts.data.prompts.system}
                        after={revision.data.prompts.system}
                        value={rollbackConfirmation}
                        onChange={setRollbackConfirmation}
                        labelPrefix="復元用"
                      />
                    )}
                    <div className={styles.actions}>
                      <button
                        className={styles.secondary}
                        type="button"
                        disabled={rollbackMutation.isPending}
                        ref={cancel}
                        aria-describedby={
                          changedPrompts.length > 0 ? "prompt-restore-warning" : undefined
                        }
                        onClick={cancelRollback}
                      >
                        キャンセル
                      </button>
                      <button
                        className={styles.primary}
                        type="button"
                        disabled={!canRollback}
                        onClick={() => rollbackMutation.mutate()}
                      >
                        {rollbackMutation.isPending ? "復元しています" : "新しい版として復元"}
                      </button>
                    </div>
                    {rollbackMutation.isError && (
                      <PanelState
                        title={
                          isRevisionConflict(rollbackMutation.error)
                            ? "別の版が保存されています"
                            : "復元できませんでした"
                        }
                        message={
                          isRevisionConflict(rollbackMutation.error)
                            ? "編集欄で最新の版を確認してください。"
                            : rollbackMutation.error instanceof RecordsApiError
                              ? rollbackMutation.error.message
                              : "選択内容を保持したまま、もう一度お試しください。"
                        }
                      />
                    )}
                  </section>
                )}
                {canWrite &&
                  !selectedIsCurrent &&
                  rollbackTarget === null &&
                  !rollbackSameContent && (
                    <div className={styles.actions}>
                      <button
                        className={styles.secondary}
                        type="button"
                        onClick={() => startRollback(selectedRevision)}
                      >
                        この版を復元
                      </button>
                    </div>
                  )}
              </>
            )}
          </section>
        )}
      </div>
    </dialog>
  );
}
