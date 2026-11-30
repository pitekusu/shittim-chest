import type { Root } from "hast";
import Markdown, { type Components, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

import commonStyles from "../styles/common.module.css";
import styles from "./RecordMarkdown.module.css";

function MarkdownScroll({
  children,
  label,
  className = "",
}: {
  readonly children: React.ReactNode;
  readonly label: string;
  readonly className?: string;
}) {
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A scrollable region must be keyboard reachable.
    <section className={`${styles.scroll} ${className}`} aria-label={label} tabIndex={0}>
      {children}
    </section>
  );
}

const markdownComponents: Components = {
  a: ({ children, href, title }) =>
    href ? (
      <a href={href} title={title} rel="noreferrer">
        {children}
      </a>
    ) : (
      children
    ),
  img: ({ alt }) => alt,
  pre: ({ children }) => (
    <MarkdownScroll label="コードブロック" className={styles.codeScroll}>
      <pre>{children}</pre>
    </MarkdownScroll>
  ),
  table: ({ children }) => (
    <MarkdownScroll label="表">
      <table>{children}</table>
    </MarkdownScroll>
  ),
};

const recordLinkUrl: UrlTransform = (value, key) => {
  if (key !== "href" || !/^https:\/\/[^/\\\s?#@]/i.test(value)) return undefined;
  const url = URL.parse(value);
  if (url?.protocol === "https:" && url.hostname && !url.username && !url.password) {
    return url.href;
  }
  return undefined;
};

function recordQuestionHeading() {
  return (tree: Root) => {
    const first = tree.children[0];
    const properties = { className: [commonStyles.japaneseHeading], tabIndex: -1 };
    if (first?.type === "element" && (first.tagName === "p" || /^h[1-6]$/.test(first.tagName))) {
      first.tagName = "h1";
      first.properties = properties;
    } else {
      tree.children.unshift({
        type: "element",
        tagName: "h1",
        properties,
        children: [{ type: "text", value: "議題" }],
      });
    }
  };
}

export function RecordMarkdown({
  children,
  className,
  question = false,
}: {
  readonly children: string;
  readonly className: string;
  readonly question?: boolean;
}): React.JSX.Element {
  return (
    <div className={`${styles.body} ${className}`}>
      <Markdown
        components={markdownComponents}
        remarkPlugins={[remarkGfm]}
        rehypePlugins={question ? [recordQuestionHeading] : undefined}
        urlTransform={recordLinkUrl}
      >
        {children}
      </Markdown>
    </div>
  );
}
