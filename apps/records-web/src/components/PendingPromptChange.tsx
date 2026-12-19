import { memo, useState } from "react";

import { normalizePrompt } from "../hooks/useAdminPromptEditor";
import { lineDiff, type LineDiffEntry } from "../lib/lineDiff";
import styles from "../styles/prompts.module.css";

const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

function excerpt(text: string) {
  // Keep emoji, kana with combining marks and the underlying raw text intact.
  let length = 0;
  for (const { index } of graphemes.segment(text)) {
    if (++length > 60) return { text: text.slice(0, index) + "…", shortened: true };
  }
  return { text, shortened: false };
}

function ChangedLines({
  name,
  lines,
}: {
  readonly name: string;
  readonly lines: readonly LineDiffEntry[];
}) {
  const [expanded, setExpanded] = useState(false);
  const additions = lines.filter((line) => line.kind === "added");
  const sample = additions.length ? additions : lines;
  const preview = sample.slice(0, 2).map((line) => ({
    number: line.afterLine ?? line.beforeLine,
    ...excerpt(line.text),
  }));
  const truncated = sample.length > preview.length || preview.some((line) => line.shortened);
  const toggle = expanded ? "行の比較を閉じる" : "変更前と比べる";
  return (
    <>
      <span className={styles.tally}>
        削除 {lines.length - additions.length}行　追加 {additions.length}行
      </span>
      <details open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary aria-label={name + "の" + toggle}>{toggle}</summary>
        {expanded && (
          <div className={styles.delta}>
            {lines.map((line) => (
              <p
                key={line.kind + (line.afterLine ?? line.beforeLine)}
                className={styles.line}
                data-kind={line.kind}
              >
                <span>
                  {line.kind === "removed" ? "削除" : "追加"} {line.afterLine ?? line.beforeLine}
                  行目
                </span>
                <span>{line.text || "（空行）"}</span>
              </p>
            ))}
          </div>
        )}
      </details>
      {!expanded && (
        <div className={styles.excerpt}>
          <p>
            {additions.length ? "追加した行" : "削除した行"}
            {truncated && "（抜粋）"}
          </p>
          {preview.map((line) => (
            <p className={styles.line} key={line.number}>
              <span>{line.number}行目</span>
              <span>{line.text || "（空行）"}</span>
            </p>
          ))}
        </div>
      )}
    </>
  );
}

// Only recompute the edited prompt. An invalid paste must never start a diff.
export const PendingPromptChange = memo(function PendingPromptChange({
  name,
  before,
  after,
  invalid,
  person,
}: {
  readonly name: string;
  readonly before: string;
  readonly after: string;
  readonly invalid: boolean;
  readonly person?: string;
}) {
  return (
    <li className={styles.changeItem} data-person={person}>
      <h3>{name}</h3>
      {invalid ? (
        <span className={styles.error}>要修正</span>
      ) : (
        <ChangedLines
          name={name}
          lines={lineDiff(normalizePrompt(before), normalizePrompt(after)).filter(
            (line) => line.kind !== "context",
          )}
        />
      )}
    </li>
  );
});
