import type { LexicalV2IndexedField } from "./features.js";

export type LexicalV2FrequencyProjection = "exactFrequencies" | "identifierFrequencies";

/**
 * The postings one search reads, assembled for that search's terms only: each source's weighted
 * frequency of a term, in source order. Building every term's postings when an index is created
 * cost the whole corpus on each knowledge query, while a search reads a few dozen terms
 * (ADR-0831). Assembled postings live as long as the search, so a long-lived index does not grow
 * with the terms its callers have asked for.
 */
export class LexicalV2TermPostings {
  private readonly assembled = {
    exactFrequencies: new Map<string, ReadonlyMap<number, number>>(),
    identifierFrequencies: new Map<string, ReadonlyMap<number, number>>(),
  };

  constructor(private readonly sources: readonly { fields: readonly LexicalV2IndexedField[] }[]) {}

  /** Source index to weighted frequency; empty when no source holds the term. */
  get(term: string, projection: LexicalV2FrequencyProjection): ReadonlyMap<number, number> {
    const known = this.assembled[projection].get(term);
    if (known !== undefined) return known;
    const postings = new Map<number, number>();
    this.sources.forEach((source, sourceIndex) => {
      let frequency = 0;
      for (const field of source.fields) {
        frequency += (field[projection].get(term) ?? 0) * field.weight;
      }
      if (frequency > 0) postings.set(sourceIndex, frequency);
    });
    this.assembled[projection].set(term, postings);
    return postings;
  }
}
