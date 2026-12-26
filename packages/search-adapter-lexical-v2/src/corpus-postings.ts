import type { LexicalV2SourceField } from "./features.js";
import {
  findTerm,
  findTermsHolding,
  NO_FIELD,
  termOf,
  type LexicalV2IndexSegment,
  type TermTable,
} from "./index-segment.js";
import { NOT_HELD, type PlacedSegment } from "./index-segments.js";

export type LexicalV2TermKind = keyof Pick<LexicalV2IndexSegment, "exact" | "identifiers">;

interface CorpusSegment {
  segment: LexicalV2IndexSegment;
  /** The corpus field each of the segment's fields is, or `NO_FIELD` for one the corpus lacks. */
  fields: Int32Array;
}

/**
 * One corpus's postings over the segments that hold it. A corpus numbers every field of every
 * source; postings name those fields, and a source the corpus does not hold never appears.
 */
export class LexicalV2CorpusPostings {
  /** Every field of the corpus and the source it belongs to, by the field's number. */
  readonly fields: readonly LexicalV2SourceField[];
  readonly sourceOf: Uint32Array;
  /** Each source's count of exact terms. */
  readonly lengths: Uint32Array;
  private readonly segments: CorpusSegment[];

  constructor(
    fieldsOf: readonly (readonly LexicalV2SourceField[])[],
    placed: readonly PlacedSegment[],
  ) {
    this.fields = fieldsOf.flat();
    this.sourceOf = new Uint32Array(this.fields.length);
    this.lengths = new Uint32Array(fieldsOf.length);
    const firstField = new Uint32Array(fieldsOf.length);
    let next = 0;
    fieldsOf.forEach((fields, source) => {
      firstField[source] = next;
      this.sourceOf.fill(source, next, (next += fields.length));
    });
    this.segments = placed.map(({ segment, sources: corpusSources }) => {
      const fields = new Int32Array(segment.fieldStarts.at(-1)!).fill(NO_FIELD);
      corpusSources.forEach((corpusSource, source) => {
        if (corpusSource === NOT_HELD) return;
        this.lengths[corpusSource] = segment.lengths[source]!;
        const from = segment.fieldStarts[source]!;
        const to = segment.fieldStarts[source + 1]!;
        for (let field = from; field < to; field++)
          fields[field] = firstField[corpusSource]! + field - from;
      });
      return { segment, fields };
    });
  }

  /** Visits every corpus field that holds the term, with its count there. */
  each(term: string, kind: LexicalV2TermKind, visit: (field: number, count: number) => void): void {
    for (const { segment, fields } of this.segments) {
      const ordinal = findTerm(segment[kind], term);
      if (ordinal !== undefined) visitPostings(segment[kind], ordinal, fields, visit);
    }
  }

  /** Visits corpus fields with a word that holds the term, a field once for each such word. */
  eachInside(term: string, visit: (field: number) => void): void {
    for (const { segment, fields } of this.segments) {
      for (const ordinal of findTermsHolding(segment.exact, term))
        visitPostings(segment.exact, ordinal, fields, visit);
    }
  }

  /** Each source's frequency of the term, every field's count times that field's weight. */
  weighted(term: string, kind: LexicalV2TermKind): Map<number, number> {
    const frequencies = new Map<number, number>();
    this.each(term, kind, (field, count) => {
      const source = this.sourceOf[field]!;
      frequencies.set(source, (frequencies.get(source) ?? 0) + count * this.fields[field]!.weight);
    });
    return frequencies;
  }

  /** The exact terms of titles, paths, and labels. */
  headVocabulary(): Set<string> {
    const vocabulary = new Set<string>();
    for (const { segment, fields } of this.segments) {
      const { exact } = segment;
      for (let ordinal = 0; ordinal < exact.starts.length; ordinal++) {
        for (let at = exact.offsets[ordinal]!; at < exact.offsets[ordinal + 1]!; at += 2) {
          const field = fields[exact.postings[at]!]!;
          if (field === NO_FIELD || this.fields[field]!.name === "text") continue;
          vocabulary.add(termOf(exact, ordinal));
          break;
        }
      }
    }
    return vocabulary;
  }
}

function visitPostings(
  table: TermTable,
  ordinal: number,
  fields: Int32Array,
  visit: (field: number, count: number) => void,
): void {
  for (let at = table.offsets[ordinal]!; at < table.offsets[ordinal + 1]!; at += 2) {
    const field = fields[table.postings[at]!]!;
    if (field !== NO_FIELD) visit(field, table.postings[at + 1]!);
  }
}
