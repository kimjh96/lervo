import type { LexicalV2IndexedField } from "./features.js";

export type LexicalV2FrequencyProjection = "exactFrequencies" | "identifierFrequencies";

const NO_POSTINGS: ReadonlyMap<number, number> = new Map();

interface ProjectionPostings {
  readonly postings: Map<string, ReadonlyMap<number, number>>;
  /** Field reads spent on single terms so far. */
  spent: number;
  /** Entries that building every term's postings reads, counted when first needed. */
  entries: number | undefined;
  /** Whether every term's postings are held, so an absent term has none. */
  complete: boolean;
}

/**
 * Each source's weighted frequency of a term, in source order, for one index and every search
 * on it. Building every term's postings when an index is created cost the whole corpus on each
 * knowledge query, while one search reads a few dozen terms (ADR-0833). A term's postings are
 * therefore assembled when a search first asks for it, by reading every source's fields once, and
 * kept for later searches. An index that answers many searches would keep paying that read for
 * each new term, so once the reads spent on a projection's terms would pass what reading every
 * field's frequencies once costs, every term's postings for that projection are built at once.
 * Postings then cost at most about twice the cheaper of the two ways, and never hold more terms
 * than the corpus has.
 */
export class LexicalV2TermPostings {
  private readonly fieldCount: number;
  private readonly projections: Record<LexicalV2FrequencyProjection, ProjectionPostings> = {
    exactFrequencies: { postings: new Map(), spent: 0, entries: undefined, complete: false },
    identifierFrequencies: { postings: new Map(), spent: 0, entries: undefined, complete: false },
  };

  constructor(private readonly sources: readonly { fields: readonly LexicalV2IndexedField[] }[]) {
    this.fieldCount = sources.reduce((count, source) => count + source.fields.length, 0);
  }

  /** Source index to weighted frequency; empty when no source holds the term. */
  get(term: string, projection: LexicalV2FrequencyProjection): ReadonlyMap<number, number> {
    const state = this.projections[projection];
    const known = state.postings.get(term);
    if (known !== undefined) return known;
    if (state.complete) return NO_POSTINGS;
    state.entries ??= this.entryCount(projection);
    if (state.spent + this.fieldCount > state.entries) {
      this.buildEvery(projection);
      return state.postings.get(term) ?? NO_POSTINGS;
    }
    state.spent += this.fieldCount;
    const postings = new Map<number, number>();
    this.sources.forEach((source, sourceIndex) => {
      let frequency = 0;
      for (const field of source.fields) {
        frequency += (field[projection].get(term) ?? 0) * field.weight;
      }
      if (frequency > 0) postings.set(sourceIndex, frequency);
    });
    // An absent term is not kept, so terms no source holds do not grow the index.
    if (postings.size > 0) state.postings.set(term, postings);
    return postings.size > 0 ? postings : NO_POSTINGS;
  }

  /** What building every term's postings reads: one entry per term of each field. */
  private entryCount(projection: LexicalV2FrequencyProjection): number {
    let count = 0;
    for (const source of this.sources) {
      for (const field of source.fields) count += field[projection].size;
    }
    return count;
  }

  private buildEvery(projection: LexicalV2FrequencyProjection): void {
    const state = this.projections[projection];
    const every = new Map<string, Map<number, number>>();
    this.sources.forEach((source, sourceIndex) => {
      for (const field of source.fields) {
        for (const [term, count] of field[projection]) {
          const postings = every.get(term) ?? new Map<number, number>();
          postings.set(sourceIndex, (postings.get(sourceIndex) ?? 0) + count * field.weight);
          every.set(term, postings);
        }
      }
    });
    state.postings.clear();
    for (const [term, postings] of every) state.postings.set(term, postings);
    state.complete = true;
  }
}
