import type { ReactNode } from "react";

import type { AvatarRef } from "../api/types";
import { revisionDateParts } from "../lib/dateTime";
import common from "../styles/common.module.css";
import styles from "../styles/editorialPaper.module.css";
import { Avatar } from "./Avatar";

const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

export function RankingPortrait({
  avatar,
  name,
  portrait = false,
}: {
  readonly avatar: AvatarRef;
  readonly name: string;
  readonly portrait?: boolean;
}) {
  return (
    <span className={portrait ? styles.portrait : styles.avatar} aria-hidden="true">
      <Avatar
        avatar={avatar}
        fallbackText={graphemes.segment(name.trim()).containing(0)?.segment ?? "?"}
      />
    </span>
  );
}

export function RankingName({ name }: { readonly name: string }) {
  return <bdi data-word={/^[A-Za-z0-9_.-]+$/u.test(name)}>{name}</bdi>;
}

export function RankingTime({
  value,
  label = "最終集計",
}: {
  readonly value: string;
  readonly label?: string;
}) {
  const { month, day, time } = revisionDateParts(value);
  return (
    <span className={styles.stamp}>
      {label}{" "}
      <time dateTime={value}>
        <span>
          {month}
          {day}
        </span>{" "}
        <span>{time}</span>
      </time>
    </span>
  );
}

export function RankingHeader({
  id,
  title,
  description,
  children,
}: {
  readonly id: string;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <header className={styles.sectionHead}>
      <div className={styles.sectionLabel}>
        <h2 id={id} className={common.japaneseHeading}>
          {title}
        </h2>
        {description}
      </div>
      {children}
    </header>
  );
}

export function RankingOptions<T extends string>({
  name,
  label,
  options,
  value,
  onChange,
}: {
  readonly name: string;
  readonly label: string;
  readonly options: readonly (readonly [T, string])[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}) {
  function select(input: HTMLInputElement, next: T) {
    // Removing the old values can shorten the document and move the focused
    // radio. Reserve only the space, never a previous period's numbers or date.
    const section = input.closest("section");
    const label = section?.querySelector(`.${styles.sectionLabel}`);
    if (section && label) {
      const height = section.getBoundingClientRect().height;
      const heading = label.getBoundingClientRect().height;
      section.style.setProperty("--pending-height", `${height}px`);
      section.style.setProperty("--pending-label", `${heading}px`);
    }
    onChange(next);
  }

  return (
    <div role="radiogroup" aria-label={label} className={styles.options}>
      {options.map(([key, text]) => (
        <label key={key}>
          <input
            type="radio"
            name={name}
            checked={value === key}
            value={key}
            onChange={(event) => select(event.currentTarget, key)}
          />
          <span>{text}</span>
        </label>
      ))}
    </div>
  );
}

export function DisclosureMark() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 8l5.5 5.5L15.5 8" />
    </svg>
  );
}

export function RankingError({
  title,
  message,
  retry,
}: {
  readonly title: string;
  readonly message?: string;
  readonly retry: () => void;
}) {
  return (
    <div role="alert" className={styles.status}>
      <strong>{title}</strong>
      {message && <span>{message}</span>}
      <button type="button" className={styles.textButton} onClick={retry}>
        もう一度試す
      </button>
    </div>
  );
}
