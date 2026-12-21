import { useState, type ReactNode } from "react";

import type { AdminPromptKey, AdminPrompts } from "../api/types";
import {
  PROMPT_KEYS,
  SYSTEM_CONFIRMATION,
  changedPromptKeys,
  normalizePrompt,
} from "../hooks/useAdminPromptEditor";
import { lineDiff } from "../lib/lineDiff";
import styles from "../styles/prompts.module.css";

export const PROMPT_NAMES: Readonly<Record<AdminPromptKey, string>> = {
  system: "システム",
  moderator: "事前調査AI",
  participantA: "アロナ",
  participantB: "プラナ",
  participantC: "安倍晋三AI",
};

export function SystemConfirmation({
  before,
  after,
  value,
  onChange,
  labelPrefix,
  children,
}: {
  readonly before: string;
  readonly after: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly labelPrefix: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className={styles.warning}>
      <strong role="alert">システムプロンプトが変更されます。</strong>
      <p>安全上の制約は変更できません。変更前後の内容を確認してください。</p>
      <div className={styles.originals}>
        <section>
          <h3>変更前</h3>
          <pre>{before}</pre>
        </section>
        <section>
          <h3>変更後</h3>
          <pre>{after}</pre>
        </section>
      </div>
      <div className={styles.confirmActions}>
        <label className={styles.confirm}>
          <span>
            {labelPrefix}確認文字列　<code>{SYSTEM_CONFIRMATION}</code>
          </span>
          <input
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
        {children}
      </div>
    </div>
  );
}

function LineChanges({
  before,
  after,
  conflict,
}: {
  readonly before: string;
  readonly after: string;
  readonly conflict: boolean;
}) {
  const from = conflict ? "最新の版" : "選択した版";
  const to = conflict ? "下書き" : "現在の版";
  return (
    <>
      <div className={styles.legend} aria-hidden="true">
        <span data-kind="removed">− {from}</span>
        <span data-kind="added">＋ {to}</span>
      </div>
      <table className={styles.diff} aria-label={`${from}から${to}への行差分`}>
        <tbody>
          {lineDiff(normalizePrompt(before), normalizePrompt(after)).map((entry, index) => (
            <tr data-kind={entry.kind} key={index}>
              <td
                aria-label={
                  entry.beforeLine === null ? `${from}の行なし` : `${from} ${entry.beforeLine}行目`
                }
              >
                {entry.beforeLine ?? ""}
              </td>
              <td
                aria-label={
                  entry.afterLine === null ? `${to}の行なし` : `${to} ${entry.afterLine}行目`
                }
              >
                {entry.afterLine ?? ""}
              </td>
              <td
                aria-label={
                  entry.kind === "removed" ? "削除" : entry.kind === "added" ? "追加" : "変更なし"
                }
              >
                {entry.kind === "removed" ? "−" : entry.kind === "added" ? "+" : " "}
              </td>
              <td>
                <code>{entry.text.length === 0 ? " " : entry.text}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function PromptChange({
  name,
  before,
  after,
  changed,
  initialOpen,
  conflict,
}: {
  readonly name: string;
  readonly before: string;
  readonly after: string;
  readonly changed: boolean;
  readonly initialOpen: boolean;
  readonly conflict: boolean;
}) {
  // Only build the line table for expanded prompts. Draft edits must not reset disclosures.
  const [open, setOpen] = useState(initialOpen);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {name}
        <span data-changed={changed || undefined}>{changed ? "変更あり" : "変更なし"}</span>
      </summary>
      {open &&
        (changed ? (
          <LineChanges before={before} after={after} conflict={conflict} />
        ) : (
          <p>内容は同じです。</p>
        ))}
    </details>
  );
}

export function PromptComparison({
  before,
  after,
  conflict = false,
}: {
  readonly before: AdminPrompts;
  readonly after: AdminPrompts;
  readonly conflict?: boolean;
}) {
  const changed = changedPromptKeys(before, after);
  return (
    <div className={styles.changes}>
      {PROMPT_KEYS.map((key) => (
        <PromptChange
          key={key}
          name={PROMPT_NAMES[key]}
          before={before[key]}
          after={after[key]}
          changed={changed.includes(key)}
          initialOpen={changed[0] === key}
          conflict={conflict}
        />
      ))}
    </div>
  );
}
