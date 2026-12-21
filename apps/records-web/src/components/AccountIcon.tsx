const paths = {
  user: "M15.75 7a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM5 20v-1a5.5 5.5 0 0 1 5.5-5.5h3A5.5 5.5 0 0 1 19 19v1",
  logout:
    "M10.5 4H4.7a1.2 1.2 0 0 0-1.2 1.2v13.6A1.2 1.2 0 0 0 4.7 20h5.8M9 12h11.5M16 7.5l4.5 4.5-4.5 4.5",
  chevrons: "m7.5 9 4.5-4.5L16.5 9m-9 6 4.5 4.5 4.5-4.5",
  right: "m9 6 6 6-6 6",
  close: "m5 5 14 14M5 19 19 5",
  check: "m4 12 5 5L20 6",
};

export function AccountIcon({ kind }: { readonly kind: keyof typeof paths }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      aria-hidden="true"
      focusable="false"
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
