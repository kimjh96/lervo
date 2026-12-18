import { lexicalV2Trigrams } from "./features.js";

/** Trigrams of the title, path, and label vocabulary, for fuzzy aliases of unmatched terms. */
export interface VocabularyGrams {
  terms: ReadonlyMap<string, ReadonlySet<string>>;
  gramCounts: ReadonlyMap<string, number>;
}

export function vocabularyGrams(vocabulary: ReadonlySet<string>): VocabularyGrams {
  const terms = new Map<string, Set<string>>();
  const gramCounts = new Map<string, number>();
  for (const term of [...vocabulary].sort()) {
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
