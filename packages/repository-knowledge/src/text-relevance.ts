// Which of many short texts are most about what one text says (rule lifecycle, "The rule review").
// The texts are read once, one at a time, and only the counts of the sought words are kept, so a
// long history costs time and not memory. What is kept can be taken up again, so a later look reads
// only the texts added since. It ranks by shared words and judges nothing: a text it
// puts first can still be about something else.
const WORD = /[\p{L}\p{N}]+/gu;
/** The usual BM25 values: how fast a repeated word stops counting, and how far length matters. */
const REPETITION = 1.2;
const LENGTH_SHARE = 0.75;

const words = (text: string): string[] =>
  text.normalize("NFKC").toLocaleLowerCase("und").match(WORD) ?? [];

/** A ranking to take up again: the counts over every text read, and the texts it put first. */
export interface TextRelevanceKept {
  texts: number;
  totalLength: number;
  /** How many of the texts hold each sought word. */
  holding: [word: string, texts: number][];
  first: { key: string; length: number; counts: [word: string, count: number][] }[];
}

export interface TextRelevance {
  add(key: string, text: string): void;
  /** The keys of the texts that share a word with what is sought, the most relevant first. */
  first(limit: number): string[];
  /** What a later ranking of the same words needs, with the `limit` most relevant texts. */
  keep(limit: number): TextRelevanceKept;
}

/**
 * Ranks texts by the words they share with `sought`; a word few of the texts hold counts more.
 * With `kept`, it goes on from an earlier ranking of the same words. A text that ranking left out
 * does not come back, even if its words have become rarer among the texts since.
 */
export function textRelevance(
  sought: string,
  kept: TextRelevanceKept | null = null,
): TextRelevance {
  const wanted = new Set(words(sought));
  const matched = (kept?.first ?? []).map(({ key, length, counts }) => ({
    key,
    length,
    counts: new Map(counts),
  }));
  const holding = new Map(kept?.holding);
  let texts = kept?.texts ?? 0;
  let totalLength = kept?.totalLength ?? 0;
  const ranked = (limit: number) => {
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
      .map((entry) => ({ entry, score: score(entry) }))
      .sort((left, right) => right.score - left.score)
      .slice(0, limit)
      .map(({ entry }) => entry);
  };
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
    first: (limit) => ranked(limit).map(({ key }) => key),
    keep: (limit) => ({
      texts,
      totalLength,
      holding: [...holding],
      first: ranked(limit).map(({ key, length, counts }) => ({
        key,
        length,
        counts: [...counts],
      })),
    }),
  };
}
