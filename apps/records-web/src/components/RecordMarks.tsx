import type { ParticipantSlot } from "../api/types";
import { participantPortraits } from "../lib/victoryPortrait";
import styles from "../styles/record.module.css";
import { Avatar } from "./Avatar";

export function Portrait({ slot }: { readonly slot: ParticipantSlot }) {
  return (
    <span className={styles.portrait} data-person={slot} aria-hidden="true">
      <Avatar avatar={{ ...participantPortraits[slot], alt: "" }} />
    </span>
  );
}

export function RecordArrow({ back = false }: { readonly back?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      aria-hidden="true"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.65"
    >
      <path d={back ? "M20 12H4M10 6L4 12L10 18" : "M4 12H20M14 6L20 12L14 18"} />
    </svg>
  );
}
