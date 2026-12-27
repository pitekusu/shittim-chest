import { useId } from "react";

import type { ParticipantSlot } from "../api/types";
import marks from "../assets/archive-marks.svg?no-inline";
import landscape from "../assets/archive-sky.svg?no-inline";
import { memorialParticipants } from "../lib/memorialParticipants";
import styles from "../styles/archiveMarks.module.css";
import { PersonalSeal } from "./PersonalSeal";

const flourishes = {
  "participant-a": "M3 9C21 5 57 2.5 82 4S92 14 73 9 57 2 98 6.5",
  "participant-b": "M2 6Q34 9.5 72 6L92 4 97 6 92 8 86 6",
  "participant-c": "M3 9Q35 4 66 5L91 3 M67 9L96 7",
};

export function ArchiveSignature({
  slot,
  name,
}: {
  readonly slot: ParticipantSlot;
  readonly name: string;
}) {
  return (
    <b
      className={styles.signature}
      data-person={slot}
      data-autograph={name === memorialParticipants[slot].name ? "" : undefined}
    >
      <bdi>{name}</bdi>
      <svg
        aria-hidden="true"
        className={styles.ink}
        viewBox="0 0 100 14"
        preserveAspectRatio="none"
      >
        <path
          d={flourishes[slot]}
          pathLength="1"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      </svg>
      <PersonalSeal slot={slot} placement="index" />
    </b>
  );
}

export function HourMark({ period }: { readonly period: string }) {
  return (
    <svg
      aria-hidden="true"
      className={styles.hour}
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <use href={`${marks}#${period}`} />
    </svg>
  );
}

export function ArchiveSky() {
  const id = useId();
  return (
    <span className={styles.scene} aria-hidden="true">
      <svg viewBox="0 0 320 202" fill="none">
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2=".12" y2="1">
            <stop stopColor="var(--sky-high)" />
            <stop offset=".55" stopColor="var(--sky-low)" />
            <stop offset=".87" stopColor="var(--horizon)" />
          </linearGradient>
          <clipPath id={`${id}-edge`}>
            <path d="M1 180V76Q26 70 57 46C93 16 134 7 184 15Q222 20 251 42L296 68 319 74V180L287 188 213 184Q124 201 1 180Z" />
          </clipPath>
        </defs>
        <g clipPath={`url(#${id}-edge)`}>
          <rect width="320" height="202" fill={`url(#${id})`} />
          <use href={`${landscape}#sun`} className={styles.sun} />
          <use href={`${landscape}#clouds`} className={styles.clouds} />
          <use href={`${landscape}#haze`} fill="var(--horizon)" />
          <use href={`${landscape}#stars`} className={styles.stars} />
          <use href={`${landscape}#birds`} className={styles.birds} stroke="var(--far)" />
          <use href={`${landscape}#hills`} fill="var(--far)" />
          <use href={`${landscape}#town`} fill="var(--town)" />
          <use href={`${landscape}#windows`} className={styles.windows} />
          <use href={`${landscape}#observatory`} fill="var(--near)" />
          <use href={`${landscape}#dome`} stroke="var(--horizon)" />
          <use href={`${landscape}#lamps`} fill="var(--window)" />
          <use href={`${landscape}#shore`} fill="var(--front)" />
        </g>
        <path
          d="M1 181 9 170 22 172 38 165 71 164 94 168 134 175 171 189Q79 197 1 181Z"
          fill="var(--front)"
        />
        <path
          d="M30 191q54 7 90 3m100-1q43 0 74-6"
          stroke="var(--near)"
          strokeWidth="2"
          opacity=".58"
        />
      </svg>
    </span>
  );
}
