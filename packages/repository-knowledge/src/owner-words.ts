// The owner's own words, as pure text: whether a quote is what the owner said and not a piece of it,
// and how much of a long turn a check has to see. Which text is the owner's is never read from its
// shape: only words the app numbered when the owner sent them are the owner's (ADR-0700).

const collapsed = (text: string): string => text.replace(/\s+/gu, " ").trim();
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)]|[①-⑳])\s+/u;
const LEADING_NAME = /^@([\p{L}\p{N}_.-]+)[\s,:]+/u;

/**
 * The text without the @names it starts with, when each names one of `addressees`, the team's
 * agents: there they only say whom the message is for (pli_0c96a5fb, pli_2e68442c). Any other
 * @word, such as `@types`, and an @name later in the text, is part of what the owner said.
 */
function withoutAddressees(text: string, addressees: readonly string[]): string {
  const known = new Set(addressees.map((name) => name.toLowerCase()));
  let rest = text.trimStart();
  for (let match = LEADING_NAME.exec(rest); match !== null; match = LEADING_NAME.exec(rest)) {
    if (!known.has(match[1]!.toLowerCase())) break;
    rest = rest.slice(match[0].length);
  }
  return rest;
}

const segmenter = new Intl.Segmenter("und", { granularity: "sentence" });

/** The sentences of a text, each without its list marker, quotation marks, or end punctuation. */
export function ownerSentences(text: string): string[] {
  return sentences(text);
}

function sentences(text: string): string[] {
  return text
    .split("\n")
    .flatMap((line) =>
      [...segmenter.segment(line.replace(LIST_ITEM, ""))].map((part) =>
        collapsed(part.segment)
          .replace(/^["'“‘(\s]+/u, "")
          .replace(/[\s.!?。…"'”’)]+$/u, ""),
      ),
    )
    .filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));
}

/**
 * The ways a text's sentences are read. A line break inside a sentence is spacing too, so each text
 * is read by its lines and as one line, with and without the @names it starts with.
 */
function readings(text: string, addressees: readonly string[]): string[][] {
  const bare = withoutAddressees(text, addressees);
  return [sentences(text), sentences(collapsed(text)), sentences(bare), sentences(collapsed(bare))];
}

/**
 * Whether the owner said exactly this in `turn`: the whole turn, or whole sentences of it in a row.
 * A piece of a sentence is refused, because it can say the opposite of the sentence. Spacing, line
 * breaks, and the team agents' @names the message starts with do not count, in the turn or the quote.
 */
export function ownerSaid(
  turn: string,
  quote: string,
  addressees: readonly string[] = [],
): boolean {
  if (sentences(quote).length === 0) return false;
  if (collapsed(turn) === collapsed(quote)) return true;
  return readings(turn, addressees).some((said) =>
    readings(quote, addressees).some(
      (quoted) =>
        quoted.length > 0 &&
        said.some((_, start) =>
          quoted.every((sentence, index) => said[start + index] === sentence),
        ),
    ),
  );
}

const WORD_CHARACTER = /[\p{L}\p{N}]/u;

/** Whether `words` stand in `text` as whole words in a row, not inside a longer word. */
function holdsWords(text: string, words: string): boolean {
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
    const before = [...text.slice(0, at)].at(-1) ?? "";
    const after = [...text.slice(at + words.length)][0] ?? "";
    if (!WORD_CHARACTER.test(before) && !WORD_CHARACTER.test(after)) return true;
  }
  return false;
}

/**
 * Whether the quote is words the owner said in a row in `turn`, but not whole sentences. It still
 * confirms nothing, as `ownerSaid` says; it only tells a quote cut short from words never said
 * (pli_c1eaebe1).
 */
export function ownerSaidOnlyPart(
  turn: string,
  quote: string,
  addressees: readonly string[] = [],
): boolean {
  if (ownerSaid(turn, quote, addressees)) return false;
  return readings(turn, addressees).some((said) =>
    readings(quote, addressees).some(
      (quoted) => quoted.length > 0 && holdsWords(said.join(" "), quoted.join(" ")),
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
