import type { Root } from "hast";
import Markdown, { type Components, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

import { opinionParagraphs, questionLead, questionTitleLimit } from "../lib/questionLead";
import commonStyles from "../styles/common.module.css";
import { QuestionWords } from "./QuestionWords";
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
  h1: ({ children, className, tabIndex }) =>
    tabIndex === -1 ? (
      <h1 className={className} tabIndex={tabIndex}>
        <QuestionWords>{children}</QuestionWords>
      </h1>
    ) : (
      <h2>{children}</h2>
    ),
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

// 構文解析後のプレーンな段落だけを分ける。リンクや強調、コード、表は組み直さない。
const opinionComponents: Components = {
  ...markdownComponents,
  p: ({ children }) =>
    typeof children === "string" ? (
      opinionParagraphs(children).map((paragraph, index) => <p key={index}>{paragraph}</p>)
    ) : (
      <p>{children}</p>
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
    let title = "議題";
    if (first?.type === "element" && (first.tagName === "p" || /^h[1-6]$/.test(first.tagName))) {
      const length = (first.position?.end.offset ?? 0) - (first.position?.start.offset ?? 0);
      if (length <= questionTitleLimit) {
        first.tagName = "h1";
        first.properties = properties;
        return;
      }
      const lead = first.children[0];
      if (first.tagName === "p" && lead?.type === "text") {
        const sentence = questionLead(lead.value);
        if (sentence) {
          title = sentence;
          lead.value = lead.value.slice(title.length).trimStart();
        }
      }
      first.tagName = "p";
    }
    tree.children.unshift({
      type: "element",
      tagName: "h1",
      properties,
      children: [{ type: "text", value: title }],
    });
  };
}

export function RecordMarkdown({
  children,
  className,
  question = false,
  opinion = false,
}: {
  readonly children: string;
  readonly className: string;
  readonly question?: boolean;
  readonly opinion?: boolean;
}): React.JSX.Element {
  return (
    <div className={`${styles.body} ${className}`}>
      <Markdown
        components={opinion ? opinionComponents : markdownComponents}
        remarkPlugins={[remarkGfm]}
        rehypePlugins={question ? [recordQuestionHeading] : undefined}
        urlTransform={recordLinkUrl}
      >
        {children}
      </Markdown>
    </div>
  );
}
