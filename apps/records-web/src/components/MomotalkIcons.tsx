import styles from "../styles/momotalk.module.css";

const paths = {
  image:
    "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 16l5-5 4 4 3-3 6 6M17 8.5A1.5 1.5 0 1 1 14 8.5a1.5 1.5 0 0 1 3 0",
  search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0M15 15l6 6",
  order: "M3 5h10M3 12h7M3 19h4M18 4v16m-4-4 4 4 4-4",
  calendar: "M7 3v4m10-4v4M3 10h18M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2",
  chevron: "m6 9 6 6 6-6",
  check: "m5 12 4 4L19 6",
  back: "M20 12H4m7 7-7-7 7-7",
  next: "m9 6 6 6-6 6",
  pause: "M8 5v14m8-14v14",
  resume: "M6 4v16l13-8z",
  replay: "M4 10a8.2 8.2 0 1 1 1.2 7M4 4v6h6",
  skip: "M4 5v14l10-7zM19 5v14",
  up: "M5 3h14M12 21V7m-6 6 6-6 6 6",
  down: "M5 21h14M12 3v14m-6-6 6 6 6-6",
  expand: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  save: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  close: "m5 5 14 14M5 19 19 5",
};

export function TalkIcon({ name }: { readonly name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function Peach() {
  return (
    <svg viewBox="0 0 42 42" className={styles.peach} width="42" height="42" aria-hidden="true">
      <path
        fill="currentColor"
        d="M21 10C24 4 30 2 36 3c-1 5-6 9-14 9 0 0-1-1-1-2ZM18 10C13 11 8 8 7 3c5-.2 10 1 11 7Z"
      />
      <path
        fill="currentColor"
        d="M12 34C4.4 32 1 27.5 2 21c1-6.2 5.8-10.7 12.2-10C18 11.4 20 14 22 16.8c2-3.5 4.5-4.9 8-4.7 6 .3 10.2 5 10 11.8C39.8 31.6 33.4 36 24.1 36H19l-7.8 4 1.1-5.7Z"
      />
      {[13, 21, 29].map((cx) => (
        <circle key={cx} cx={cx} cy="24" r="2.05" fill="var(--mast)" />
      ))}
    </svg>
  );
}
export function RoomMark({ find = false }: { readonly find?: boolean }) {
  return (
    <svg viewBox="0 0 32 32" width="32" height="32" fill="currentColor" aria-hidden="true">
      {find ? (
        <>
          <circle cx="15.8" cy="11" r="7.4" />
          <path d="M3.5 28a12.5 11 0 0 1 25 0Z" />
          <path
            d="M8 7C5 5 8 2 16 2s11 3 8 5"
            fill="none"
            stroke="var(--rose)"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <path d="M2 8.2Q2 5 5.2 5H27q3 0 3 3.2v13.2q0 3.1-3 3.1H15L8 30v-5.5H5.2Q2 24.5 2 21.4Z" />
          {[10, 16, 22].map((cx) => (
            <circle key={cx} cx={cx} cy="15" r="1.6" fill="var(--tray-mark)" />
          ))}
        </>
      )}
    </svg>
  );
}
export function Heart() {
  return (
    <svg
      className={styles.heart}
      aria-hidden="true"
      viewBox="0 0 32 30"
      width="27"
      height="26"
      fill="var(--rose)"
      stroke="var(--love-ink)"
      strokeLinejoin="round"
      strokeWidth="1.4"
    >
      <path d="M16 27C8 21 2 16 2 9.7 2 1.6 11 .1 16 6 21 .1 30 1.6 30 9.7 30 16 24 21 16 27Z" />
      <path
        d="M6.7 10c.2-2.6 1.8-4 4-4"
        stroke="var(--records-book-paper-light)"
        strokeWidth="2.8"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}
