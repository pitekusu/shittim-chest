import { useEffect, useRef } from "react";

import { RecordsApiError } from "../api/http";
import type { AdminRevisionSummary } from "../api/types";
import { isRevisionConflict, type useAdminPromptEditor } from "../hooks/useAdminPromptEditor";
import { formatCompletedDateTime } from "../lib/dateTime";
import styles from "../styles/prompts.module.css";
import { AdminPanelState as PanelState } from "./AdminPanelState";
import { PromptComparison, SystemConfirmation } from "./PromptComparison";

function historyError(error: unknown) {
  return error instanceof RecordsApiError ? error.message : "通信状態を確認してください。";
}

function RevisionMetadata({ item }: { readonly item: AdminRevisionSummary }) {
  return (
    <details className={styles.metadata}>
      <summary>
        <time dateTime={item.createdAt}>{formatCompletedDateTime(item.createdAt)}</time>
        <span>{item.action === "rollback" ? "復元版" : "更新"}</span>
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
  );
}

export function AdminPromptHistory({
  editor,
  canWrite,
}: {
  readonly editor: ReturnType<typeof useAdminPromptEditor>;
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
    allRevisions,
    selectedIsCurrent,
    startRollback,
    cancelRollback,
    closeRevision,
    changedPrompts,
  } = editor;
  const trigger = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const restoreHeading = useRef<HTMLHeadingElement>(null);
  const historyTitle = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (selectedRevision !== null) (restoreHeading.current ?? heading.current)?.focus();
    else if (trigger.current) {
      const origin = trigger.current;
      trigger.current = null;
      if (origin.isConnected) origin.focus();
      else historyTitle.current?.focus();
    }
  }, [selectedRevision, rollbackTarget]);

  function review(button: HTMLButtonElement, target: string, restore: boolean) {
    trigger.current = button;
    if (restore) startRollback(target);
    else selectRevision(target);
    if (selectedRevision === target) heading.current?.focus();
  }

  return (
    <>
      <section
        className={styles.history}
        data-route-motion-terminal=""
        aria-labelledby="prompt-history-title"
      >
        <h2 ref={historyTitle} id="prompt-history-title" tabIndex={-1}>
          変更履歴
        </h2>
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
        {!revisions.isPending && !revisions.isError && allRevisions.length === 0 && (
          <p className={styles.note}>まだ変更履歴はありません。</p>
        )}
        {allRevisions.length > 0 && (
          <ul className={styles.timeline}>
            {allRevisions.map((item) => {
              const isCurrent = item.revision === prompts.data?.activeRevision;
              return (
                <li key={item.revision} data-current={isCurrent || undefined}>
                  <RevisionMetadata item={item} />
                  {isCurrent ? (
                    <span className={styles.current}>使用中</span>
                  ) : (
                    <div className={styles.links}>
                      <button
                        type="button"
                        aria-pressed={selectedRevision === item.revision}
                        disabled={rollbackMutation.isPending}
                        onClick={(event) => review(event.currentTarget, item.revision, false)}
                      >
                        変更点を見る
                      </button>
                      {canWrite && (
                        <button
                          type="button"
                          disabled={rollbackMutation.isPending}
                          onClick={(event) => review(event.currentTarget, item.revision, true)}
                        >
                          復元
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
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
        <section
          className={styles.comparison}
          data-route-motion-terminal=""
          aria-labelledby="prompt-revision-detail-title"
        >
          <header className={styles.row}>
            <h2 ref={heading} id="prompt-revision-detail-title" tabIndex={-1}>
              変更点の比較
            </h2>
            <button className={styles.secondary} type="button" onClick={closeRevision}>
              閉じる
            </button>
          </header>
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
                  <p>選択した版の5つの本文をまとめて保存します。過去の版は書き換えません。</p>
                  {changedPrompts.length > 0 && (
                    <strong role="alert">未保存の変更は復元した内容に置き換わります。</strong>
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
    </>
  );
}
