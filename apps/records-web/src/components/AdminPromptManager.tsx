import { Tabs } from "@base-ui/react/tabs";
import { Fragment, useEffect, useRef, useState } from "react";

import { RecordsApiError } from "../api/http";
import type { AdminPromptKey, AdminPrompts } from "../api/types";
import {
  PROMPT_KEYS,
  PROMPT_LIMIT_BYTES,
  isRevisionConflict,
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
import { PROMPT_NAMES, PromptComparison, SystemConfirmation } from "./PromptComparison";

const portraits = {
  system: null,
  moderator: null,
  participantA: participantPortraits["participant-a"],
  participantB: participantPortraits["participant-b"],
  participantC: participantPortraits["participant-c"],
};

const descriptions: Readonly<Record<AdminPromptKey, string>> = {
  system: "討論の事前調査、意見、投票などに共通する方針です。安全上の制約は変更できません。",
  moderator: "調査の要否を判断し、参加者に資料を渡すための指示です。",
  participantA: "アロナの話し方と判断の軸を定めます。",
  participantB: "プラナの話し方と判断の軸を定めます。",
  participantC: "安倍晋三AIの話し方と判断の軸を定めます。",
};

type Editor = ReturnType<typeof useAdminPromptEditor>;

function revealTab(list: HTMLElement, tab: HTMLElement) {
  // Only scroll the tab strip. scrollIntoView would also move the page during editing.
  if (list.scrollWidth <= list.clientWidth) return;
  const { left, right } = list.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < left) list.scrollLeft += bounds.left - left - 5;
  else if (bounds.right > right) list.scrollLeft += bounds.right - right + 5;
}

function CurrentSettings({ editor }: { readonly editor: Editor }) {
  const { prompts, status, applicationState } = editor;
  const current = prompts.data;
  return (
    <header className={styles.header}>
      <h1 className={common.japaneseHeading} tabIndex={-1}>
        プロンプト
        <wbr />
        管理
      </h1>
      <section className={styles.facts} aria-label="現在の設定">
        {current === undefined ? (
          <span>{prompts.isPending ? "設定を確認中" : "設定を取得できません"}</span>
        ) : (
          <>
            {current.activeRevision && (
              <span>
                管理版　<code>{current.activeRevision}</code>
              </span>
            )}
            {current.createdAt && (
              <time dateTime={current.createdAt}>{formatCompletedDateTime(current.createdAt)}</time>
            )}
            <strong data-state={applicationState}>
              {ADMIN_PROMPT_APPLICATION_LABELS[applicationState]}
            </strong>
          </>
        )}
      </section>
      {status.isError && current?.mode === "managed" && (
        <p className={styles.note}>適用状況を確認できないため「保存済み」と表示しています。</p>
      )}
    </header>
  );
}

function PromptTabs({
  editor,
  drafts,
  canWrite,
}: {
  readonly editor: Editor;
  readonly drafts: AdminPrompts;
  readonly canWrite: boolean;
}) {
  const { changedPrompts, invalidPrompts, updateDraft } = editor;
  const list = useRef<HTMLDivElement>(null);
  const [vertical, setVertical] = useState(false);
  useEffect(() => {
    const element = list.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    // Let the container query decide the layout, including when the user enlarges text.
    const observer = new ResizeObserver(() => {
      const column = getComputedStyle(element).flexDirection === "column";
      setVertical(column);
      const tab = element.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab && !column) revealTab(element, tab);
    });
    observer.observe(element);
    // Unsaved and validation labels also change widths without resizing the strip.
    element.querySelectorAll('[role="tab"]').forEach((tab) => observer.observe(tab));
    return () => observer.disconnect();
  }, []);
  return (
    <Tabs.Root
      defaultValue="system"
      orientation={vertical ? "vertical" : "horizontal"}
      className={styles.tabs}
    >
      <div className={styles.index}>
        <h2>{canWrite ? "編集対象" : "プロンプト参照"}</h2>
        <Tabs.List
          ref={list}
          className={styles.list}
          activateOnFocus
          aria-label={canWrite ? "編集するプロンプト" : "参照するプロンプト"}
          onKeyDown={(event) => {
            // Support the other axis as well as the standard keys handled by Base UI.
            const prev = vertical ? "ArrowLeft" : "ArrowUp";
            const next = vertical ? "ArrowRight" : "ArrowDown";
            if (event.key !== prev && event.key !== next) return;
            const tabs = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
            );
            const index = tabs.findIndex((tab) => tab === event.target);
            if (index < 0) return;
            event.preventDefault();
            tabs[(index + (event.key === next ? 1 : -1) + tabs.length) % tabs.length]?.focus();
          }}
        >
          {PROMPT_KEYS.map((key) => {
            const portrait = portraits[key];
            const invalid = invalidPrompts.includes(key);
            const state = invalid ? "要修正" : changedPrompts.includes(key) ? "未保存" : null;
            return (
              <Fragment key={key}>
                {key === "participantA" && (
                  <span aria-hidden="true" className={styles.group}>
                    参加者
                  </span>
                )}
                <Tabs.Tab
                  value={key}
                  onFocus={(event) => {
                    if (list.current && !vertical) revealTab(list.current, event.currentTarget);
                  }}
                  className={styles.tab}
                  data-person={portrait?.fallbackVariant}
                >
                  {portrait && (
                    <img src={portrait.url ?? undefined} width="52" height="52" alt="" />
                  )}
                  <span>{PROMPT_NAMES[key]}</span>{" "}
                  {state && <small data-invalid={invalid || undefined}>{state}</small>}
                </Tabs.Tab>
              </Fragment>
            );
          })}
        </Tabs.List>
      </div>
      <div className={styles.manuscript}>
        {PROMPT_KEYS.map((key) => {
          const id = `admin-prompt-${key}`;
          const value = drafts[key];
          const invalid = invalidPrompts.includes(key);
          const size = promptBytes(value);
          return (
            <Tabs.Panel key={key} value={key} keepMounted tabIndex={-1}>
              <div className={styles.row}>
                <label className={styles.title} htmlFor={id}>
                  {PROMPT_NAMES[key]}
                  {portraits[key] ? "の" : ""}プロンプト
                </label>
                <span
                  id={`${id}-count`}
                  className={styles.count}
                  data-invalid={invalid || undefined}
                >
                  {size.toLocaleString("ja-JP")} / {PROMPT_LIMIT_BYTES.toLocaleString("ja-JP")}{" "}
                  バイト
                </span>
              </div>
              <p className={styles.note} id={`${id}-help`}>
                {descriptions[key]}
              </p>
              <textarea
                id={id}
                aria-invalid={invalid || undefined}
                aria-describedby={`${id}-help ${id}-count${invalid ? " " + id + "-error" : ""}`}
                readOnly={!canWrite}
                spellCheck={false}
                autoComplete="off"
                value={value}
                onChange={(event) => updateDraft(key, event.target.value)}
              />
              {invalid && (
                <p id={`${id}-error`} className={styles.error}>
                  {size > PROMPT_LIMIT_BYTES
                    ? `上限を${(size - PROMPT_LIMIT_BYTES).toLocaleString("ja-JP")}バイト超えています。`
                    : "空白以外の文字を入力してください。"}
                </p>
              )}
            </Tabs.Panel>
          );
        })}
        {canWrite && <SaveChanges editor={editor} />}
      </div>
    </Tabs.Root>
  );
}

function SaveChanges({ editor }: { readonly editor: Editor }) {
  const {
    baseSnapshot,
    drafts,
    confirmation,
    setConfirmation,
    systemChanged,
    canApply,
    applyMutation,
    isLegacyRegistration,
    changedPrompts,
    invalidPrompts,
    successMessage,
    latestConflict,
    adoptLatestRevision,
    synchronization,
    syncError,
    syncPending,
    retrySynchronization,
  } = editor;
  if (!drafts || !baseSnapshot) return null;
  const invalid = invalidPrompts.length > 0;
  const names = (invalid ? invalidPrompts : changedPrompts)
    .map((key) => PROMPT_NAMES[key])
    .join("、");
  return (
    <>
      {systemChanged && (
        <SystemConfirmation
          before={baseSnapshot.prompts.system}
          after={drafts.system}
          value={confirmation}
          onChange={setConfirmation}
          labelPrefix="変更用"
        />
      )}
      {syncError !== null && synchronization !== null && (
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
      )}
      {latestConflict && (
        <section className={styles.warning}>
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
      <div className={styles.save}>
        <div aria-live="polite">
          {successMessage && <p>{successMessage}</p>}
          {invalid ? (
            <p className={styles.error}>要修正　{names}</p>
          ) : synchronization?.kind === "saved" ? (
            <p>最新の設定を再取得すると、未保存の変更を確認できます。</p>
          ) : changedPrompts.length > 0 ? (
            <p className={styles.unsaved}>
              未保存の変更 {changedPrompts.length}件　{names}
            </p>
          ) : (
            !successMessage && (
              <p>
                {isLegacyRegistration
                  ? "既存の設定を最初の版として保存できます。"
                  : "未保存の変更はありません。"}
              </p>
            )
          )}
        </div>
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

export default function AdminPromptManager({
  canWrite,
  csrfToken,
}: {
  readonly canWrite: boolean;
  readonly csrfToken: string;
}) {
  const editor = useAdminPromptEditor(canWrite, csrfToken);
  const { prompts, baseSnapshot, drafts, syncError } = editor;
  return (
    <article className={styles.paper}>
      <CurrentSettings editor={editor} />
      <div className={styles.workspace}>
        <section
          className={styles.editing}
          aria-label={canWrite ? "プロンプト編集" : "プロンプト参照"}
        >
          {!canWrite && (
            <p className={styles.readOnly}>閲覧専用です。変更の反映と復元は管理者が行えます。</p>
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
                baseSnapshot === null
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
          {drafts && <PromptTabs editor={editor} drafts={drafts} canWrite={canWrite} />}
        </section>
        <AdminPromptHistory editor={editor} canWrite={canWrite} />
      </div>
    </article>
  );
}
