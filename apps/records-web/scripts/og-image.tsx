import { createRoot } from "react-dom/client";

import "../src/styles/tokens.css";
import { BookCover } from "../src/components/Brand";
import book from "../src/styles/book.module.css";
import styles from "./og-image.module.css";

// Both PNGs use the same acacia.svg, bookcloth.svg and two-line Delogy imprint.
createRoot(document.getElementById("root")!).render(
  <>
    <article id="common" className={`${book.coverMaterial} ${styles.spread}`}>
      <BookCover titleId="common-title" />
    </article>
    <article id="detail" className={`${book.coverMaterial} ${styles.spread} ${styles.detail}`}>
      <BookCover titleId="detail-title" />
    </article>
  </>,
);
