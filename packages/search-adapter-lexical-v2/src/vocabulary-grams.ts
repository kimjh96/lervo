import { lexicalV2Trigrams } from "./features.js";

/** Trigrams of the title, path, and label vocabulary, for fuzzy aliases of unmatched terms. */
export interface VocabularyGrams {
  terms: ReadonlyMap<string, ReadonlySet<string>>;
  gramCounts: ReadonlyMap<string, number>;
}

export function vocabularyGrams(vocabulary: ReadonlySet<string>): VocabularyGrams {
  const terms = new Map<string, Set<string>>();
  const gramCounts = new Map<string, number>();
  for (const term of vocabulary) {
    const grams = lexicalV2Trigrams(term);
    if (grams.length === 0) continue;
    gramCounts.set(term, grams.length);
    for (const gram of grams) {
      const holders = terms.get(gram) ?? new Set<string>();
      holders.add(term);
      terms.set(gram, holders);
    }
  }
  return { terms, gramCounts };
}

/** The similarity of two equal terms. */
export const SIMILARITY_BASIS_POINTS = 10_000;
const MINIMUM_FUZZY_SIMILARITY_BASIS_POINTS = 6_000;
const MAXIMUM_FUZZY_ALIASES_PER_TERM = 8;

/**
 * Vocabulary terms that share enough trigrams with each query term, keyed to their best
 * similarity in basis points; at most eight per query term, most similar first.
 */
export function fuzzyAliases(
  grams: VocabularyGrams,
  queryTerms: readonly string[],
): Map<string, number> {
  const aliases = new Map<string, number>();
  for (const queryTerm of queryTerms) {
    const queryGrams = lexicalV2Trigrams(queryTerm);
    if (queryGrams.length === 0) continue;
    const overlaps = new Map<string, number>();
    for (const gram of queryGrams) {
      for (const term of grams.terms.get(gram) ?? []) {
        overlaps.set(term, (overlaps.get(term) ?? 0) + 1);
      }
    }
    const ranked = [...overlaps]
      .map(([term, overlap]) => ({
        term,
        similarity: Math.floor(
          (2 * overlap * SIMILARITY_BASIS_POINTS) /
            (queryGrams.length + grams.gramCounts.get(term)!),
        ),
      }))
      .filter(
        (item) =>
          item.similarity >= MINIMUM_FUZZY_SIMILARITY_BASIS_POINTS && item.term !== queryTerm,
      )
      .sort(
        (left, right) =>
          right.similarity - left.similarity ||
          (left.term < right.term ? -1 : left.term > right.term ? 1 : 0),
      )
      .slice(0, MAXIMUM_FUZZY_ALIASES_PER_TERM);
    for (const item of ranked) {
      aliases.set(item.term, Math.max(aliases.get(item.term) ?? 0, item.similarity));
    }
  }
  return aliases;
}
