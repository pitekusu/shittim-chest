export function MemorialIcon({
  kind,
}: {
  kind: "lock" | "save" | "past" | "next" | "close" | "check" | "expand" | "list" | "down";
}) {
  const paths = {
    lock: "M7 10V7a5 5 0 0 1 10 0v3M6 10h12a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 18 21H6a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 6 10ZM12 14v3",
    save: "M12 2v13m-5-5 5 5 5-5M4 16v5h16v-5",
    past: "m15 5-7 7 7 7",
    next: "m9 5 7 7-7 7",
    close: "m5 5 14 14M5 19 19 5",
    check: "m4 12 5 5L20 6",
    down: "m5 9 7 7 7-7",
    expand: "M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6",
    list: "M3 6h1m5 0h12M3 12h1m5 0h12M3 18h1m5 0h12",
  };
  return (
    <svg
      aria-hidden="true"
      width="1.22em"
      height="1.22em"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[kind]} />
    </svg>
  );
}
