/** A passage of a source that holds words its rewrite does not, each run marked with ⟦ ⟧. */
export interface DroppedPassage {
  text: string;
}

interface Word {
  value: string;
  start: number;
  end: number;
}

/** How far from a word its neighbours stand that tell one use of it from another. */
const NEIGHBOUR_DISTANCES = [1, 2] as const;
/** Words at most this far apart are marked as one run. */
const RUN_GAP_WORDS = 3;
/** How much of the line a marked run keeps on each side. */
const CONTEXT_CHARACTERS = 160;

function wordsOf(text: string): Word[] {
  return [...text.matchAll(/[\p{L}\p{N}]+(?:[-'’.][\p{L}\p{N}]+)*/gu)].map((match) => ({
    value: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function countOf(words: readonly Word[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { value } of words) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

/** Each word with its neighbours after it, as pairs that keep their distance. */
function pairsOf(words: readonly Word[]): Set<string> {
  const pairs = new Set<string>();
  for (const [index, { value }] of words.entries())
    for (const distance of NEIGHBOUR_DISTANCES) {
      const other = words[index + distance];
      if (other !== undefined) pairs.add(`${distance} ${value} ${other.value}`);
    }
  return pairs;
}

/**
 * Which uses of a word the rewrite dropped, when it kept some of them: first those whose
 * neighbours in the source do not stand beside the word in the rewrite.
 */
function droppedIndexes(source: readonly Word[], rewrite: readonly Word[]): number[] {
  const kept = countOf(rewrite);
  const pairs = pairsOf(rewrite);
  const uses = new Map<string, number[]>();
  for (const [index, { value }] of source.entries()) {
    const indexes = uses.get(value);
    if (indexes === undefined) uses.set(value, [index]);
    else indexes.push(index);
  }
  const gone = (index: number) => {
    const word = source[index];
    return word !== undefined && !kept.has(word.value);
  };
  const standing = (index: number) => {
    const { value } = source[index]!;
    let score = 0;
    for (const distance of NEIGHBOUR_DISTANCES) {
      const before = source[index - distance]?.value;
      const after = source[index + distance]?.value;
      if (before !== undefined && pairs.has(`${distance} ${before} ${value}`)) score += 1;
      if (after !== undefined && pairs.has(`${distance} ${value} ${after}`)) score += 1;
    }
    return score - (gone(index - 1) ? 2 : 0) - (gone(index + 1) ? 2 : 0);
  };
  const dropped: number[] = [];
  for (const [value, indexes] of uses) {
    const missing = indexes.length - (kept.get(value) ?? 0);
    if (missing <= 0) continue;
    dropped.push(
      ...(missing === indexes.length
        ? indexes
        : indexes
            .map((index) => ({ index, score: standing(index) }))
            .sort((left, right) => left.score - right.score || left.index - right.index)
            .slice(0, missing)
            .map(({ index }) => index)),
    );
  }
  return dropped.sort((left, right) => left - right);
}

/**
 * The places where `source` uses a word more often than `rewrite` does, in source order. It counts
 * words and knows none of them, so it says where to look and never whether something was lost.
 * Its cost grows with the two texts and not with their product.
 */
export function droppedPassages(source: string, rewrite: string): DroppedPassage[] {
  const words = wordsOf(source);
  const runs: { from: number; to: number }[] = [];
  for (const index of droppedIndexes(words, wordsOf(rewrite))) {
    const last = runs.at(-1);
    if (last !== undefined && index - last.to <= RUN_GAP_WORDS) last.to = index;
    else runs.push({ from: index, to: index });
  }
  return runs.map(({ from, to }) => {
    const start = words[from]!.start;
    const end = words[to]!.end;
    const left = Math.max(source.lastIndexOf("\n", start) + 1, start - CONTEXT_CHARACTERS);
    const lineEnd = source.indexOf("\n", end);
    const right = Math.min(lineEnd < 0 ? source.length : lineEnd, end + CONTEXT_CHARACTERS);
    return {
      text: `${source.slice(left, start)}⟦${source.slice(start, end)}⟧${source.slice(end, right)}`,
    };
  });
}
