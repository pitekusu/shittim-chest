import book from "../styles/book.module.css";
import styles from "../styles/common.module.css";

export function ArchiveSeal({ className }: { readonly className: string }) {
  return <span className={`${book.seal} ${className}`} aria-hidden="true" />;
}

export function BookIndex({ className }: { readonly className: string }) {
  return (
    <span className={`${book.index} ${className}`} aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

export function BookSignature() {
  return (
    <p className={book.signature} lang="en">
      <ArchiveSeal className={book.imprint} />
      <span>Shittim Chest</span> <span>Archive</span>
    </p>
  );
}

export function BookCover({
  titleId,
  leavesClassName = "",
}: {
  readonly titleId?: string;
  readonly leavesClassName?: string;
}) {
  const Title = titleId ? "h1" : "span";
  return (
    <>
      <BookIndex className={`${book.leaves} ${leavesClassName}`} />
      <header className={book.cover}>
        <Title id={titleId} className={book.title}>
          シッテムの箱 <span>議事録</span>
        </Title>
        <BookSignature />
      </header>
    </>
  );
}

export function BrandMark({ compact = false }: { readonly compact?: boolean }) {
  return (
    <span className={compact ? styles.brandMarkCompact : styles.brandMark} aria-hidden="true">
      <span />
    </span>
  );
}

function ProductNameLines() {
  return (
    <>
      <span className={styles.productNameLine}>THE SHITTIM</span>
      <span className={styles.productNameLine}>CHEST ARCHIVE</span>
    </>
  );
}

export function ProductName({ headingId }: { readonly headingId?: string }) {
  const accessibleName = "The Shittim Chest Archive";
  if (headingId) {
    return (
      <h1
        id={headingId}
        className={`${styles.productName} ${styles.japaneseHeading}`}
        aria-label={accessibleName}
        lang="en"
      >
        <ProductNameLines />
      </h1>
    );
  }
  return (
    <span className={styles.productName} aria-label={accessibleName} lang="en">
      <ProductNameLines />
    </span>
  );
}
