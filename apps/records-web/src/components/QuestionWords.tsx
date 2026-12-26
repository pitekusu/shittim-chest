import { Children, type ReactNode } from "react";
import common from "../styles/common.module.css";

const words = new Intl.Segmenter("ja", { granularity: "word" });
const keep = /^[\p{Script=Han}\p{Script=Katakana}々ー]{2,}$/u;

// Keep a Japanese word intact without inserting spaces or hard line breaks.
// Markdown links and inline code keep their existing children.
export function QuestionWords({ children }: { readonly children: ReactNode }) {
  return Children.map(children, (child) =>
    typeof child !== "string" || child.length > 320
      ? child
      : Array.from(words.segment(child), ({ segment, index, isWordLike }) =>
          isWordLike && keep.test(segment) ? (
            <span key={index} className={common.japaneseWord}>
              {segment}
            </span>
          ) : (
            segment
          ),
        ),
  );
}
