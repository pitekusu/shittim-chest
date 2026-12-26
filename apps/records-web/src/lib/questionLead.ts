// About two lines beside the vote result. The archive preview and document
// use the same first sentence, without deriving a title from arbitrary words.
export const questionTitleLimit = 56;
const sentences = new Intl.Segmenter("ja", { granularity: "sentence" });

// Intl.Segmenter は「見えた！」と続く引用の途中にも文の境界を返す。会話と地の文を切り離さない。
function* sentenceEnds(text: string) {
  let depth = 0;
  for (const { index, segment } of sentences.segment(text)) {
    for (const mark of segment.match(/[「『」』]/gu) ?? []) {
      depth = mark === "「" || mark === "『" ? depth + 1 : Math.max(0, depth - 1);
    }
    if (depth === 0 && /[。！？!?](?:[」』）】”]+\s+|\s*)$/u.test(segment))
      yield index + segment.length;
  }
}

export function questionLead(text: string): string | undefined {
  // リンクなどで途切れたMarkdownの断片や、文の途中を見出しにしない。
  const end = sentenceEnds(text).next().value;
  if (!end) return;
  const title = text.slice(0, end).trimEnd();
  if (title.length < 6 || title.length > questionTitleLimit || title.includes("\n")) return;
  return title;
}

// 意見の長い一段落だけを、数行ごとの文末で区切る。原文を切り捨てず、短い末尾を残さない。
export function opinionParagraphs(text: string): string[] {
  if (text.length <= 160) return [text];
  const parts: string[] = [];
  let start = 0;
  for (const end of sentenceEnds(text)) {
    if (text.length - end < 40) break;
    if (end - start >= 96) {
      parts.push(text.slice(start, end));
      start = end;
    }
  }
  parts.push(text.slice(start));
  return parts;
}
