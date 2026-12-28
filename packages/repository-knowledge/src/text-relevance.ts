// Which of many short texts are most about what one text says (rule lifecycle, "The rule review").
// The texts are read once, one at a time, and only the counts of the sought words are kept, so a
// long history costs time and not memory. It ranks by shared words and judges nothing: a text it
// puts first can still be about something else.
const WORD = /[\p{L}\p{N}]+/gu;
/** The usual BM25 values: how fast a repeated word stops counting, and how far length matters. */
const REPETITION = 1.2;
const LENGTH_SHARE = 0.75;

const words = (text: string): string[] =>
  text.normalize("NFKC").toLocaleLowerCase("und").match(WORD) ?? [];

export interface TextRelevance {
  add(key: string, text: string): void;
  /** The keys of the texts that share a word with what is sought, the most relevant first. */
  first(limit: number): string[];
}

/** Ranks texts by the words they share with `sought`; a word few of the texts hold counts more. */
export function textRelevance(sought: string): TextRelevance {
  const wanted = new Set(words(sought));
  const matched: { key: string; length: number; counts: Map<string, number> }[] = [];
  const holding = new Map<string, number>();
  let texts = 0;
  let totalLength = 0;
  return {
    add(key, text) {
      const read = words(text);
      texts += 1;
      totalLength += read.length;
      const counts = new Map<string, number>();
      for (const word of read) if (wanted.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
      if (counts.size === 0) return;
      matched.push({ key, length: read.length, counts });
      for (const word of counts.keys()) holding.set(word, (holding.get(word) ?? 0) + 1);
    },
    first(limit) {
      const rarity = (word: string) => {
        const held = holding.get(word)!;
        return Math.log(1 + (texts - held + 0.5) / (held + 0.5));
      };
      const score = ({ length, counts }: (typeof matched)[number]) => {
        const damping =
          REPETITION * (1 - LENGTH_SHARE + (LENGTH_SHARE * length * texts) / totalLength);
        let sum = 0;
        for (const [word, count] of counts)
          sum += (rarity(word) * count * (REPETITION + 1)) / (count + damping);
        return sum;
      };
      return matched
        .map((entry) => ({ key: entry.key, score: score(entry) }))
        .sort((left, right) => right.score - left.score)
        .slice(0, limit)
        .map(({ key }) => key);
    },
  };
}
