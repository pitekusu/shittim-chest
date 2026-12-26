// About two lines beside the vote result. The archive preview and document
// use the same first sentence, without deriving a title from arbitrary words.
export const questionTitleLimit = 56;
const sentences = new Intl.Segmenter("ja", { granularity: "sentence" });

export function questionLead(text: string): string | undefined {
  const first = sentences.segment(text).containing(0)?.segment;
  if (!first) return;
  const title = first.trimEnd();
  if (title.length < 6 || title.length > questionTitleLimit) return;
  // A Markdown text node can stop halfway through a sentence before a link.
  if (first.length === text.length && !/[。！？!?]$/u.test(title)) return;
  return title;
}
