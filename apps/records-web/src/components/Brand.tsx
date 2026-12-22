import { useState } from "react";

import book from "../styles/book.module.css";

export function ArchiveSeal({ className }: { readonly className: string }) {
  return <span className={`${book.seal} ${className}`} aria-hidden="true" />;
}

export function BookIndex({
  className,
  idle = false,
}: {
  readonly className: string;
  readonly idle?: boolean;
}) {
  const [active, setActive] = useState(() => (idle ? Math.floor(Math.random() * 3) : -1));
  return (
    <span className={`${book.index} ${className}`} aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className={active === index ? book.peek : undefined}
          onAnimationEnd={
            active === index
              ? () => setActive((index + 1 + Math.floor(Math.random() * 2)) % 3)
              : undefined
          }
        />
      ))}
    </span>
  );
}

export function BookSignature({ textOnly = false }: { readonly textOnly?: boolean }) {
  const Tag = textOnly ? "span" : "p";
  return (
    <Tag className={textOnly ? book.wordmark : book.signature} lang="en">
      {!textOnly && <ArchiveSeal className={book.imprint} />}
      <span>Shittim Chest</span> <span>Archive</span>
    </Tag>
  );
}

export function BookCover({
  titleId,
  leavesClassName = "",
  idle = false,
}: {
  readonly titleId?: string;
  readonly leavesClassName?: string;
  readonly idle?: boolean;
}) {
  const Title = titleId ? "h1" : "span";
  return (
    <>
      <BookIndex className={`${book.leaves} ${leavesClassName}`} idle={idle} />
      <header className={book.cover}>
        <Title id={titleId} className={book.title}>
          シッテムの箱 <span>議事録</span>
        </Title>
        <BookSignature />
      </header>
    </>
  );
}
