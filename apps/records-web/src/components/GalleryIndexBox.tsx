import { memo, useId } from "react";

import styles from "../styles/galleryIndexBox.module.css";

function IndexCard({
  x,
  className,
  icon,
}: {
  readonly x: number;
  readonly className: string;
  readonly icon: string;
}) {
  return (
    <g className={`${styles.indexCard} ${className}`}>
      <path
        fill="var(--tab-color)"
        stroke="var(--tab-outline)"
        strokeWidth="1.2"
        d={`M58 66H${x - 2}q3 0 4-3l2-9q1-3 4-3h26q4 0 5 3l2 9q1 3 4 3H206q3 0 3 4v69H55V70q0-4 3-4Z`}
      />
      <path
        stroke="var(--index-paper)"
        strokeOpacity=".64"
        strokeWidth="1.2"
        d={`M${x + 7} 54h29`}
      />
      <rect
        fill="var(--index-stationery)"
        stroke="var(--tab-outline)"
        strokeWidth="1.3"
        x="55"
        y="65"
        width="154"
        height="75"
        rx="2.5"
      />
      <path d="M60 68.8H204" stroke="var(--tab-color)" strokeWidth="2" />
      <rect
        x="66"
        y="76"
        width="31"
        height="27"
        rx="1.8"
        fill="var(--tab-color)"
        fillOpacity=".32"
      />
      <path
        d={icon}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        stroke="var(--records-book-navy)"
      />
      <path stroke="var(--records-book-navy)" strokeWidth="3.5" d="M105 79H148" />
      <path
        stroke="var(--records-book-navy)"
        opacity=".4"
        strokeWidth="1.8"
        d="M105 87h84m-84 6h61m-61 6h71M66 112h130M66 119h110"
      />
      <path stroke="var(--tab-color)" strokeWidth="3.6" d="M179 79h7m3 0h7" />
    </g>
  );
}

export const GalleryIndexBox = memo(function GalleryIndexBox() {
  const id = useId();
  return (
    <svg aria-hidden="true" className={styles.indexBox} viewBox="0 0 264 168" fill="none">
      <defs>
        <linearGradient id={`${id}-metal`} x1="0" y1="0" x2="0.24" y2="1">
          <stop stopColor="var(--records-book-marker)" />
          <stop offset=".56" stopColor="var(--index-highlight)" />
          <stop offset=".57" stopColor="var(--records-book-marker)" />
          <stop offset="1" stopColor="var(--index-bronze)" />
        </linearGradient>
        <linearGradient id={`${id}-shadow`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="var(--records-book-navy)" stopOpacity="0" />
          <stop offset="1" stopColor="var(--records-book-navy)" stopOpacity=".19" />
        </linearGradient>
        <pattern id={`${id}-weave`} patternUnits="userSpaceOnUse" width="5" height="6">
          <path
            d="M0 1h3m0 3h2M1 1v2m3 1v2"
            stroke="var(--records-book-imprint)"
            strokeOpacity=".13"
            strokeWidth=".7"
          />
          <path
            d="M1 0v1m0 3v2m3-5v2m0 1v2M0 3h2m1 2h2"
            stroke="var(--records-book-spine)"
            strokeOpacity=".45"
            strokeWidth=".6"
          />
        </pattern>
      </defs>
      <rect
        x="38"
        y="152"
        width="188"
        height="12"
        rx="5"
        fill="var(--records-book-spine)"
        opacity=".13"
      />
      <path
        d="M38 100L48 66Q49 63 53 63H211Q215 63 216 66L226 100 222 152H42Z"
        fill="var(--records-book-spine)"
        stroke="var(--index-thread)"
        strokeWidth="1.5"
      />
      <path
        d="M39 99 50 66M225 99 214 66"
        stroke="var(--records-book-imprint)"
        strokeWidth="1.4"
        opacity=".6"
      />
      <IndexCard
        x={63}
        className={styles.schoolTab}
        icon="M70 86 81.5 80 93 86ZM71 98h21M73 88v7m6-7v7m5-7v7m6-7v7"
      />
      <IndexCard
        x={109}
        className={styles.starTab}
        icon="m81.5 79.5 3.1 6.4 7.4.9-5.3 5.2 1.3 7.2-6.5-3.6-6.5 3.6 1.3-7.2-5.3-5.2 7.4-.9Z"
      />
      <IndexCard
        x={155}
        className={styles.photosTab}
        icon="M75 83h17v12H75ZM71 87v12h17M81 89h5M83.5 86.5v5"
      />
      <g stroke="var(--index-rule)" fill="var(--index-stationery)">
        <path d="M53 75h158v42H53z" />
        <path d="M51 80h162v42H51z" />
        <path d="M50 85h164v42H50z" />
        <path d="M49 90h166v42H49z" />
      </g>
      <path d="M56 94H208" stroke="var(--records-persona-cyan)" strokeWidth="3" />
      <path fill={`url(#${id}-shadow)`} d="M49 75h166v26H49z" />
      <rect
        x="38"
        y="97"
        rx="3"
        width="188"
        height="62"
        fill="var(--records-book-spine)"
        stroke="var(--index-thread)"
        strokeWidth="1.3"
      />
      <rect x="38" y="96" rx="3" width="188" height="59" fill="var(--records-book-cover)" />
      <rect x="38" y="96" rx="3" width="188" height="59" fill={`url(#${id}-weave)`} />
      <path stroke="var(--records-book-imprint)" opacity=".7" strokeWidth="1" d="M40 97H224" />
      <path
        stroke="var(--records-book-imprint)"
        strokeOpacity=".54"
        strokeDasharray="2 3"
        d="M44 102H220V150H44Z"
      />
      <rect x="89" y="110" width="86" height="29" rx="3" fill="var(--records-book-spine)" />
      <rect
        x="90"
        y="108"
        width="84"
        height="28"
        rx="3"
        fill={`url(#${id}-metal)`}
        stroke="var(--index-bronze)"
        strokeWidth=".8"
      />
      <rect
        x="99.5"
        y="112"
        width="65"
        height="19"
        fill="var(--records-book-spine)"
        stroke="var(--index-bronze)"
      />
      <path d="M100.8 113.8h62.4v16h-62.4z" fill="var(--index-paper)" />
      <g strokeWidth="4.5">
        <path stroke="var(--records-persona-cyan)" d="M127 116l-4 12" />
        <path stroke="var(--records-persona-pink)" d="M134 116l-4 12" />
        <path stroke="var(--records-persona-lavender)" d="M141 116l-4 12" />
      </g>
      <path d="M110 142h44l-4-6h-36z" fill="var(--records-book-spine)" />
      <path d="M109 140h46l-5-6h-36z" fill={`url(#${id}-metal)`} stroke="var(--index-bronze)" />
      <path d="M110 140H154" stroke="var(--index-highlight)" strokeWidth="1.8" />
      <circle cx="95" cy="122" r="1.7" fill="var(--index-bronze)" />
      <circle cx="169" cy="122" r="1.7" fill="var(--index-bronze)" />
    </svg>
  );
});
