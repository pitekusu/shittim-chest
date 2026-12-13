import styles from "../styles/memorial.module.css";

// The same seal appears on the closed letter and opens once during admission.
export function MemorialLetter() {
  return (
    <svg className={styles.letter} viewBox="0 0 480 320" aria-hidden="true" fill="none">
      <rect
        x="12"
        y="26"
        width="456"
        height="280"
        rx="7"
        fill="#c0e2f7"
        stroke="#659bbb"
        strokeWidth="2"
      />
      <path d="M13 298V35l225 150L467 35v263" fill="#e3f3fc" />
      <path
        d="m14 298 207-150q18-12 38 0l207 150"
        fill="#f9fdff"
        stroke="#aad0e3"
        strokeWidth="2"
      />
      <path d="M14 294h452v6H14z" fill="#66c9ed" />
      <path d="M166 294h150v6H166z" fill="#ec9ec4" />
      <path d="M316 294h150v6H316z" fill="#b3a5ed" />
      <g className={styles.flap}>
        <path
          d="M13 33Q13 26 20 26H460Q467 26 467 33L259 191q-19 14-38 0Z"
          fill="white"
          stroke="#80b3d4"
          strokeWidth="2"
        />
        <path d="M29 34 240 192 451 34" stroke="#b7dff2" strokeWidth="3" />
        <path d="M206 111h68m-56 8h44" stroke="#92cfe7" strokeWidth="2" />
        <path d="m230 72 10-10 10 10-10 10z" stroke="#59c9e4" strokeWidth="4" />
        <circle cx="240" cy="72" r="22" stroke="#7cd8f0" />
      </g>
      <g className={styles.seal}>
        <path d="M151 184h178m-164 7h150" stroke="#82bedb" strokeWidth="2" />
        <path d="m146 184 6-6 6 6-6 6zm176 0 6-6 6 6-6 6z" fill="#62bedd" />
        <circle cx="240" cy="183" r="57" fill="#f9fcff" stroke="#73b8d8" strokeWidth="2" />
        <circle cx="240" cy="183" r="50" fill="#125384" stroke="#f2ce87" strokeWidth="3" />
        <path d="m240 141 42 42-42 42-42-42z" fill="#114673" stroke="#83ecfa" strokeWidth="2" />
        <path d="M229 182v-9a11 11 0 0 1 22 0v9" stroke="white" strokeWidth="5" />
        <rect x="223" y="178" width="34" height="23" rx="4" fill="white" />
        <path d="m240 196-6-6a3.6 3.6 0 0 1 6-4 3.6 3.6 0 0 1 6 4z" fill="#e67798" />
      </g>
    </svg>
  );
}
