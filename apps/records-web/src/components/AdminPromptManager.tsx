import { Tabs } from "@base-ui/react/tabs";
import { useEffect, useRef, type RefObject } from "react";

import { RecordsApiError } from "../api/http";
import type { AdminPromptKey, AdminPrompts } from "../api/types";
import {
  PROMPT_KEYS,
  PROMPT_LIMIT_BYTES,
  isRevisionConflict,
  type AdminPromptEditor,
  promptBytes,
  useAdminPromptEditor,
} from "../hooks/useAdminPromptEditor";
import { ADMIN_PROMPT_APPLICATION_LABELS } from "../lib/adminPromptState";
import { formatCompletedDateTime } from "../lib/dateTime";
import { participantPortraits } from "../lib/victoryPortrait";
import common from "../styles/common.module.css";
import styles from "../styles/prompts.module.css";
import { AdminPanelState as PanelState } from "./AdminPanelState";
import { AdminPromptHistory } from "./AdminPromptHistory";
import { PendingPromptChange } from "./PendingPromptChange";
import { PROMPT_NAMES, PromptComparison, SystemConfirmation } from "./PromptComparison";

const portraits = {
  system: null,
  moderator: null,
  participantA: participantPortraits["participant-a"],
  participantB: participantPortraits["participant-b"],
  participantC: participantPortraits["participant-c"],
};

function promptHelp(key: AdminPromptKey) {
  if (key === "system")
    return "討論の事前調査、意見、投票などに共通する方針です。安全上の制約は変更できません。";
  if (key === "moderator") return "調査の要否を判断し、参加者に資料を渡すための指示です。";
  return "口調や判断の基準を指定します。";
}

function CurrentSettings({ editor }: { readonly editor: AdminPromptEditor }) {
  const { prompts, status, applicationState } = editor;
  const current = prompts.data;
  return (
    <section className={styles.facts} aria-label="現在の設定">
      {current === undefined ? (
        <span>{prompts.isPending ? "設定を確認中" : "設定を取得できません"}</span>
      ) : (
        <>
          <div className={styles.savedAt}>
            {current.createdAt && (
              <time dateTime={current.createdAt}>
                {formatCompletedDateTime(current.createdAt)} <span>保存（日本時間）</span>
              </time>
            )}
            <strong data-state={applicationState}>
              {ADMIN_PROMPT_APPLICATION_LABELS[applicationState]}
            </strong>
          </div>
          {current.activeRevision && (
            <span className={styles.revision}>
              版ID <code>{current.activeRevision}</code>
            </span>
          )}
          {status.isError && current.mode === "managed" && (
            <p className={styles.note}>適用状況を確認できないため「保存済み」と表示しています。</p>
          )}
        </>
      )}
    </section>
  );
}

function revealTab(list: HTMLElement, tab: HTMLElement) {
  // Only scroll the tab strip. scrollIntoView would also move the page during editing.
  if (list.scrollWidth <= list.clientWidth) return;
  const { left, right } = list.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < left) list.scrollLeft += bounds.left - left - 5;
  else if (bounds.right > right) list.scrollLeft += bounds.right - right + 5;
}

function PromptIndex({
  editor,
  canWrite,
}: {
  readonly editor: AdminPromptEditor;
  readonly canWrite: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = list.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const tab = element.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab) revealTab(element, tab);
    });
    observer.observe(element);
    element.querySelectorAll('[role="tab"]').forEach((tab) => observer.observe(tab));
    return () => observer.disconnect();
  }, []);

  return (
    <Tabs.List
      ref={list}
      className={styles.list}
      activateOnFocus
      aria-label={canWrite ? "編集するプロンプト" : "参照するプロンプト"}
      onKeyDown={(event) => {
        // Retain the up/down shortcuts from the previous vertical index.
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        const tabs = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
        );
        const index = tabs.findIndex((tab) => tab === event.target);
        if (index < 0) return;
        event.preventDefault();
        tabs[(index + (event.key === "ArrowDown" ? 1 : -1) + tabs.length) % tabs.length]?.focus();
      }}
    >
      {PROMPT_KEYS.map((key) => {
        const invalid = editor.invalidPrompts.includes(key);
        const state = invalid ? "要修正" : editor.changedPrompts.includes(key) ? "未保存" : null;
        return (
          <Tabs.Tab
            key={key}
            id={`admin-prompt-${key}-tab`}
            value={key}
            className={styles.tab}
            data-person={portraits[key]?.fallbackVariant}
            onFocus={(event) => {
              if (list.current) revealTab(list.current, event.currentTarget);
            }}
          >
            <span>{PROMPT_NAMES[key]}</span>{" "}
            {state && <small data-invalid={invalid || undefined}>{state}</small>}
          </Tabs.Tab>
        );
      })}
    </Tabs.List>
  );
}

function PromptField({
  prompt,
  value,
  invalid,
  canWrite,
  updateDraft,
}: {
  readonly prompt: AdminPromptKey;
  readonly value: string;
  readonly invalid: boolean;
  readonly canWrite: boolean;
  readonly updateDraft: AdminPromptEditor["updateDraft"];
}) {
  const id = `admin-prompt-${prompt}`;
  const portrait = portraits[prompt];
  const size = promptBytes(value);

  return (
    <Tabs.Panel value={prompt} data-person={portrait?.fallbackVariant} keepMounted tabIndex={-1}>
      <div className={styles.lead}>
        <div className={styles.caption}>
          <h2>
            <label htmlFor={id}>
              {PROMPT_NAMES[prompt]}
              {portrait ? "の" : ""}プロンプト
            </label>
          </h2>
          <p id={`${id}-help`}>{promptHelp(prompt)}</p>
        </div>
        {portrait?.url && (
          <span className={styles.portrait}>
            <img
              alt=""
              src={portrait.url}
              width="110"
              height="110"
              onError={(event) => {
                event.currentTarget.hidden = true;
              }}
            />
          </span>
        )}
      </div>
      <textarea
        id={id}
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-help ${id}-count${invalid ? " " + id + "-error" : ""}`}
        readOnly={!canWrite}
        spellCheck={false}
        autoComplete="off"
        value={value}
        onChange={(event) => updateDraft(prompt, event.target.value)}
      />
      <div className={styles.fieldEnd}>
        {invalid && (
          <p id={`${id}-error`} className={styles.error} role="alert">
            {size > PROMPT_LIMIT_BYTES
              ? `上限を${(size - PROMPT_LIMIT_BYTES).toLocaleString("ja-JP")}バイト超えています。`
              : "空白以外の文字を入力してください。"}
          </p>
        )}
        <span id={`${id}-count`} className={styles.count} data-invalid={invalid || undefined}>
          {size.toLocaleString("ja-JP")} / {PROMPT_LIMIT_BYTES.toLocaleString("ja-JP")} バイト
        </span>
      </div>
    </Tabs.Panel>
  );
}

function SynchronizationNotice({ editor }: { readonly editor: AdminPromptEditor }) {
  const {
    synchronization,
    syncError,
    syncPending,
    retrySynchronization,
    latestConflict,
    baseSnapshot,
    drafts,
    adoptLatestRevision,
  } = editor;
  if (!drafts || !baseSnapshot) return null;
  return (
    <>
      {syncError !== null && synchronization !== null && (
        <div data-retry="">
          <PanelState
            busy={syncPending}
            title={
              synchronization.kind === "saved"
                ? "保存した設定を再取得できませんでした"
                : "最新の版を取得できませんでした"
            }
            message={
              synchronization.kind === "saved"
                ? "保存は完了しています。入力内容を保持したまま、最新の設定を再取得してください。"
                : "入力内容と編集の基準を保持しています。最新の版を取得してから基準を変更できます。"
            }
            onRetry={retrySynchronization}
          />
        </div>
      )}
      {latestConflict && (
        <section className={styles.warning} data-conflict="" tabIndex={-1}>
          <strong role="alert">別の画面で新しい版が保存されました。</strong>
          <p>
            入力内容は保持しています。最新の版と下書きの違いを確認してから、編集の基準を変更してください。
          </p>
          <p className={styles.note}>
            編集の基準　{baseSnapshot.activeRevision ?? "既存設定"}
            <br />
            最新の版　{latestConflict.activeRevision ?? "既存設定"}
          </p>
          <PromptComparison before={latestConflict.prompts} after={drafts} conflict />
          <button className={styles.secondary} type="button" onClick={adoptLatestRevision}>
            最新の版を基準にする
          </button>
        </section>
      )}
    </>
  );
}

function focusInvalidPrompt(key: AdminPromptKey) {
  const id = `admin-prompt-${key}`;
  // Base UI selects the panel on tab focus. Wait for it to remove inert before
  // focusing the editor, including when the tab was outside the visible strip.
  const tab = document.getElementById(`${id}-tab`);
  tab?.focus({ preventScroll: true });
  requestAnimationFrame(() => {
    tab?.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
    focusNotice(document.getElementById(id), "nearest");
  });
}

function SaveChanges({ editor }: { readonly editor: AdminPromptEditor }) {
  const {
    canApply,
    applyMutation,
    isLegacyRegistration,
    invalidPrompts,
    changedPrompts,
    successMessage,
    synchronization,
  } = editor;
  const firstInvalid = invalidPrompts[0];
  return (
    <>
      <div className={styles.save} data-save="">
        <output tabIndex={-1}>
          {successMessage && <span>{successMessage}</span>}
          {synchronization?.kind === "saved" ? (
            <span>最新の設定を再取得すると、未保存の変更を確認できます。</span>
          ) : (
            changedPrompts.length === 0 &&
            !successMessage && (
              <span>
                {isLegacyRegistration
                  ? "既存の設定を最初の版として保存できます。"
                  : "未保存の変更はありません。"}
              </span>
            )
          )}
        </output>
        {firstInvalid && (
          <button
            className={styles.fixInput}
            type="button"
            onClick={() => focusInvalidPrompt(firstInvalid)}
          >
            {PROMPT_NAMES[firstInvalid]}の入力を修正
          </button>
        )}
        <button
          className={styles.primary}
          type="button"
          disabled={!canApply}
          onClick={() => applyMutation.mutate()}
        >
          {applyMutation.isPending
            ? "保存しています"
            : isLegacyRegistration
              ? "現在の設定を管理版として登録"
              : "変更を反映"}
        </button>
      </div>
      {applyMutation.isError && !isRevisionConflict(applyMutation.error) && (
        <PanelState
          title="変更を保存できませんでした"
          message={
            applyMutation.error instanceof RecordsApiError
              ? applyMutation.error.message
              : "入力内容を保持したまま、もう一度お試しください。"
          }
        />
      )}
    </>
  );
}

function PromptReview({
  editor,
  drafts,
}: {
  readonly editor: AdminPromptEditor;
  readonly drafts: AdminPrompts;
}) {
  const {
    baseSnapshot,
    changedPrompts,
    invalidPrompts,
    systemChanged,
    confirmation,
    setConfirmation,
  } = editor;
  const systemCheck = useRef<HTMLDivElement>(null);
  if (!baseSnapshot) return null;
  return (
    <>
      <aside className={styles.review} aria-labelledby="prompt-review-title">
        <div className={styles.reviewHeading}>
          <h2 id="prompt-review-title">反映する内容</h2>
          <output>{changedPrompts.length > 0 && `未保存 ${changedPrompts.length}件`}</output>
        </div>
        {changedPrompts.length > 0 && (
          <ol>
            {changedPrompts.map((key) => (
              <PendingPromptChange
                key={key}
                name={PROMPT_NAMES[key]}
                before={baseSnapshot.prompts[key]}
                after={drafts[key]}
                invalid={invalidPrompts.includes(key)}
                person={portraits[key]?.fallbackVariant}
              />
            ))}
          </ol>
        )}
        {systemChanged ? (
          <button
            className={styles.checkLink}
            type="button"
            onClick={() => focusNotice(systemCheck.current, "start")}
          >
            システムの変更を確認する
          </button>
        ) : (
          <SaveChanges editor={editor} />
        )}
      </aside>
      {systemChanged && (
        <div ref={systemCheck} className={styles.systemCheck} tabIndex={-1}>
          <SystemConfirmation
            before={baseSnapshot.prompts.system}
            after={drafts.system}
            value={confirmation}
            onChange={setConfirmation}
            labelPrefix="変更用"
          >
            <SaveChanges editor={editor} />
          </SystemConfirmation>
        </div>
      )}
    </>
  );
}

function focusNotice(target: HTMLElement | null, block: ScrollLogicalPosition) {
  target?.focus({ preventScroll: true });
  target?.scrollIntoView?.({ block, behavior: "instant" });
}

function useSaveFeedback(editor: AdminPromptEditor, history: RefObject<HTMLDialogElement | null>) {
  const container = useRef<HTMLElement>(null);
  const { syncError, syncPending, latestConflict, successMessage } = editor;
  useEffect(() => {
    if (syncPending || !(syncError || latestConflict || successMessage)) return;
    // A rollback finishes inside the modal, but the result and recovery controls
    // are in the editor. Preserve the caret if a new edit has already started.
    if (history.current?.open) history.current.close();
    if (document.activeElement?.matches("textarea, input")) return;
    const selector = syncError
      ? "[data-retry] button"
      : latestConflict
        ? "[data-conflict]"
        : "[data-save] output";
    focusNotice(
      container.current?.querySelector<HTMLElement>(selector) ?? null,
      latestConflict ? "start" : "center",
    );
  }, [history, syncError, syncPending, latestConflict, successMessage]);
  return container;
}

export default function AdminPromptManager({
  canWrite,
  csrfToken,
}: {
  readonly canWrite: boolean;
  readonly csrfToken: string;
}) {
  const editor = useAdminPromptEditor(canWrite, csrfToken);
  const { prompts, drafts, syncError, rollbackMutation, rollbackTarget, successMessage } = editor;
  const history = useRef<HTMLDialogElement>(null);
  const container = useSaveFeedback(editor, history);
  return (
    <article ref={container} className={styles.paper} data-route-motion-terminal="">
      <header className={styles.header}>
        <h1 className={common.japaneseHeading} tabIndex={-1}>
          プロンプト
          <wbr />
          管理
        </h1>
        <CurrentSettings editor={editor} />
        <button
          type="button"
          className={styles.historyLink}
          aria-label="変更履歴を開く"
          aria-haspopup="dialog"
          onClick={() => history.current?.showModal()}
        >
          <span>
            変更履歴<span>を開く</span>
          </span>
        </button>
      </header>
      <section
        className={styles.editing}
        aria-label={canWrite ? "プロンプト編集" : "プロンプト参照"}
      >
        {!canWrite && (
          <p className={styles.readOnly}>閲覧専用です。変更の反映と復元は管理者が行えます。</p>
        )}
        {/* Closing the dialog does not cancel a submitted restoration. */}
        {rollbackTarget === null && rollbackMutation.isPending && !successMessage && (
          <PanelState busy title="復元しています" message="結果はこの画面に表示します。" />
        )}
        {rollbackTarget === null &&
          rollbackMutation.isError &&
          !isRevisionConflict(rollbackMutation.error) && (
            <PanelState
              title="復元できませんでした"
              message="入力内容は保持しています。変更履歴からもう一度お試しください。"
            />
          )}
        {prompts.isPending && (
          <PanelState
            busy
            title="プロンプトを読み込んでいます"
            message="設定本文はこの画面だけで扱います。"
          />
        )}
        {prompts.isError && syncError === null && (
          <PanelState
            title={
              editor.baseSnapshot === null
                ? "プロンプトを読み込めませんでした"
                : "設定を更新できませんでした"
            }
            message={
              prompts.error instanceof RecordsApiError
                ? prompts.error.message
                : "通信状態を確認してください。"
            }
            onRetry={() => void prompts.refetch()}
          />
        )}
        {drafts && (
          <Tabs.Root defaultValue="system" className={styles.workspace}>
            <div className={styles.manuscript}>
              <PromptIndex editor={editor} canWrite={canWrite} />
              {PROMPT_KEYS.map((key) => (
                <PromptField
                  key={key}
                  prompt={key}
                  value={drafts[key]}
                  invalid={editor.invalidPrompts.includes(key)}
                  updateDraft={editor.updateDraft}
                  canWrite={canWrite}
                />
              ))}
              {canWrite && <SynchronizationNotice editor={editor} />}
            </div>
            {canWrite && <PromptReview drafts={drafts} editor={editor} />}
          </Tabs.Root>
        )}
      </section>
      <AdminPromptHistory dialog={history} editor={editor} canWrite={canWrite} />
    </article>
  );
}
