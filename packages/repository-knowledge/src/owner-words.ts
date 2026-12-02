// The owner's own words, as pure text: which part of a prompt the owner wrote, whether a quote is
// what the owner said and not a piece of it, and how much of a long turn a check has to see.

/** A line of a room message, pasted or delivered, quoted or not. */
const ROOM_LINE = /^\s*(?:>\s*)*\[Lervo room\](?:\s|$)/u;
/** The second line of a turn older releases delivered when agents paused. */
const PAUSED_SECOND_LINE = "Summarize the exchange for the owner.";

export interface OwnerPart {
  /** What the owner wrote, or null when none of it can be told to be the owner's. */
  words: string | null;
  /** The prompt is a message another agent or Lervo delivered; the owner wrote none of it. */
  delivered: boolean;
  /** Some of the prompt is left out because the owner's words in it cannot be told apart. */
  unclear: boolean;
}

/**
 * The owner's part of a prompt. A message another agent or Lervo delivered starts with a room line
 * and ends with one, Lervo's guide (Lervo ADE rooms, "Routing"). An owner who pastes such a message
 * may write before it, after its guide, or both; words inside the pasted message are never the
 * owner's. A paste cut before its guide has no end, so what follows its last room line is left out.
 */
export function ownerPartOfPrompt(prompt: string): OwnerPart {
  const lines = prompt.split("\n");
  const marked = lines.flatMap((line, index) => (ROOM_LINE.test(line) ? [index] : []));
  if (marked.length === 0) return { words: prompt, delivered: false, unclear: false };
  const before = lines.slice(0, marked[0]).join("\n").trim();
  const rest = lines
    .slice(marked.at(-1)! + 1)
    .join("\n")
    .trim();
  const ended = !lines[marked.at(-1)!]!.trimEnd().endsWith(":");
  const after = ended && !rest.startsWith(PAUSED_SECOND_LINE) ? rest : "";
  const unclear = !ended && rest !== "";
  const words = [before, after].filter((part) => part !== "").join("\n\n");
  return {
    words: words === "" ? null : words,
    delivered: words === "" && !unclear,
    unclear,
  };
}

const collapsed = (text: string): string => text.replace(/\s+/gu, " ").trim();
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)]|[①-⑳])\s+/u;

const segmenter = new Intl.Segmenter("und", { granularity: "sentence" });

/** The sentences of a text, each without its list marker, quotation marks, or end punctuation. */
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
 * Whether the owner said exactly this in `turn`: the whole turn, or whole sentences of it in a row.
 * A piece of a sentence is refused, because it can say the opposite of the sentence.
 */
export function ownerSaid(turn: string, quote: string): boolean {
  const quoted = sentences(quote);
  if (quoted.length === 0) return false;
  if (collapsed(turn) === collapsed(quote)) return true;
  const said = sentences(turn);
  return said.some((_, start) =>
    quoted.every((sentence, index) => said[start + index] === sentence),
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
