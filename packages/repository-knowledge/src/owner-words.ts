// The owner's own words, as pure text: whether a quote is what the owner said and not a piece of it,
// and how much of a long turn a check has to see. Which text is the owner's is never read from its
// shape: only words the app numbered when the owner sent them are the owner's (ADR-0700).

const collapsed = (text: string): string => text.replace(/\s+/gu, " ").trim();
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)]|[①-⑳])\s+/u;
// The @names a message or a sentence starts with only say whom it is for (pli_0c96a5fb).
const LEADING_NAMES = /^(?:@[\p{L}\p{N}_.-]+[\s,:]*)+/u;

const segmenter = new Intl.Segmenter("und", { granularity: "sentence" });

/**
 * The sentences of a text, each without its list marker, the @names it starts with, quotation
 * marks, or end punctuation.
 */
export function ownerSentences(text: string): string[] {
  return sentences(text);
}

function sentences(text: string): string[] {
  return text
    .split("\n")
    .flatMap((line) =>
      [...segmenter.segment(line.replace(LIST_ITEM, ""))].map((part) =>
        collapsed(part.segment)
          .replace(LEADING_NAMES, "")
          .replace(/^["'“‘(\s]+/u, "")
          .replace(/[\s.!?。…"'”’)]+$/u, ""),
      ),
    )
    .filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));
}

/**
 * Whether the owner said exactly this in `turn`: the whole turn, or whole sentences of it in a row.
 * A piece of a sentence is refused, because it can say the opposite of the sentence. Spacing and
 * the @names a sentence starts with do not count, in the turn or the quote.
 */
export function ownerSaid(turn: string, quote: string): boolean {
  if (sentences(quote).length === 0) return false;
  if (collapsed(turn) === collapsed(quote)) return true;
  // A line break inside a sentence, in the turn or the quote, is spacing too: each is read by its
  // lines and as one line, and whole sentences must still match.
  const readings = (text: string) => [sentences(text), sentences(collapsed(text))];
  return readings(turn).some((said) =>
    readings(quote).some(
      (quoted) =>
        quoted.length > 0 &&
        said.some((_, start) =>
          quoted.every((sentence, index) => said[start + index] === sentence),
        ),
    ),
  );
}

export const OMITTED_OWNER_TEXT = "[earlier text left out]";
const WHOLE_TURN_BYTES = 2 * 1024;

/**
 * What a check needs of a turn to judge its quoted sentences: for a long turn, its first paragraph,
 * the paragraph that leads into the quotes, the list they belong to, and everything after them,
 * where a later sentence can take them back. Only text in between is left out.
 */
export function ownerWordsExcerpt(
  turn: string,
  quotes: readonly string[],
): { text: string; omitted: boolean } {
  const whole = { text: turn, omitted: false };
  if (Buffer.byteLength(turn) <= WHOLE_TURN_BYTES) return whole;
  const paragraphs = turn.split(/\n\s*\n/u);
  const wanted = new Set(quotes.flatMap(sentences));
  let start = paragraphs.findIndex((paragraph) =>
    sentences(paragraph).some((sentence) => wanted.has(sentence)),
  );
  if (start < 0) return whole;
  while (start > 0 && LIST_ITEM.test(paragraphs[start]!)) start -= 1;
  start -= 1;
  if (start <= 1) return whole;
  return {
    text: [paragraphs[0]!, OMITTED_OWNER_TEXT, ...paragraphs.slice(start)].join("\n\n"),
    omitted: true,
  };
}
