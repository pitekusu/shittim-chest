import { createRoot } from "react-dom/client";

import "../src/styles/tokens.css";
import { BookCover, BookSignature } from "../src/components/Brand";
import book from "../src/styles/book.module.css";
import styles from "./og-image.module.css";

// The covers and the memorial imprint use the same acacia and two-line Delogy signature.
createRoot(document.getElementById("root")!).render(
  <>
    <article id="common" className={`${book.coverMaterial} ${styles.spread}`}>
      <BookCover titleId="common-title" />
    </article>
    <article id="detail" className={`${book.coverMaterial} ${styles.spread} ${styles.detail}`}>
      <BookCover titleId="detail-title" />
    </article>
    <article id="memorial" className={styles.memorial} data-records-palette="dark">
      <BookSignature />
    </article>
  </>,
);
