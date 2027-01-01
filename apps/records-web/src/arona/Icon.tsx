import type { ComponentProps } from "react";

const paths = {
  back: "M20 12H4m7-7-7 7 7 7",
  camera:
    "M8 6 9.6 3.5h4.8L16 6h3.3A2.7 2.7 0 0 1 22 8.7v8.8a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17.5V8.7A2.7 2.7 0 0 1 4.7 6ZM16.1 12.7a4.1 4.1 0 1 0-8.2 0 4.1 4.1 0 0 0 8.2 0Z",
  pause: "M7 5h3v14H7zM14 5h3v14h-3z",
  play: "M7 4.5v15l12-7.5z",
  volume: "M3 9h4l5-4v14l-5-4H3zM15.5 8.5a5 5 0 0 1 0 7M18 5.5a9 9 0 0 1 0 13",
  silent: "M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6",
  orbit:
    "M6.2 8a6.4 6.4 0 1 1 11.6 0m-11.6 8a6.4 6.4 0 0 0 11.6 0M6 9C0 10 0 14 7.9 15c11 1.3 19.3-3.7 10-6M8 15l-3.5 2.5M8 15l-2.7-3.5",
  captions:
    "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM10 10a2.5 2.5 0 1 0 0 4m8-4a2.5 2.5 0 1 0 0 4",
  sync: "M20 4v5h-5M4 20v-5h5M4 9a8.5 8.5 0 0 1 15.5-1M20 15a8.5 8.5 0 0 1-15.5 1",
  people:
    "M12 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM2 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2m1-15a3 3 0 0 1 0 6m1 2a5 5 0 0 1 5 5v2",
  reset: "M3 4v6h6M3.37 9.5a9 9 0 1 1 .21 6",
  expand: "M3 9V3h6m6 0h6v6m0 6v6h-6M9 21H3v-6",
  contract: "M3 9h6V3m12 6h-6V3m6 12h-6v6M3 15h6v6",
  close: "M5 5l14 14m0-14L5 19",
  show: "M1.8 12q10.2-16 20.4 0-10.2 16-20.4 0ZM15.2 12a3.2 3.2 0 1 0-6.4 0 3.2 3.2 0 0 0 6.4 0",
  hide: "M1.8 12q1.8-2.85 4.4-4.62M10 4.97q6.47-1.31 12.2 7.03-1.5 2.4-3.53 4.08M15.43 18.37Q8 21.78 1.8 12M9.4 9.42a3.65 3.65 0 0 0 5.18 5.16M3 3l18 18",
  zoomIn: "M5 12h14M12 5v14",
  zoomOut: "M5 12h14",
  settings:
    "M4 7h4m4 0h8M4 17h8m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm4 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
  smile:
    "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M8 14.5q4 5 8 0M7.4 10.4q1.4-2.7 2.7 0m3.8 0q1.4-2.7 2.7 0",
  angle:
    "M4 8V5a1 1 0 0 1 1-1h3m8 0h3a1 1 0 0 1 1 1v3m0 8v3a1 1 0 0 1-1 1h-3m-8 0H5a1 1 0 0 1-1-1v-3M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z",
  sky: "M4 15.5V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9.5M3 19h18M3 15.5h18M8 15a4 4 0 0 1 8 0M12 7V8m-6 2 .8.8M18 10l-.8.8",
};

export function Icon({ name }: { readonly name: keyof typeof paths }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      aria-hidden="true"
      fill={name === "play" || name === "pause" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function IconButton({
  icon,
  label,
  children,
  ...props
}: ComponentProps<"button"> & {
  readonly icon: keyof typeof paths;
  readonly label: string;
}) {
  return (
    <button type="button" title={label} aria-label={label} {...props}>
      <Icon name={icon} />
      {children}
    </button>
  );
}
