import type { LexicalV2FieldAnalysis } from "./features.js";

/**
 * An immutable inverted index over some sources: for each term, the fields that hold it and how
 * often. A search reads only its own terms' postings, never a source's whole vocabulary. Every
 * part is a string or a typed array, so storing and loading a segment decodes nothing.
 */
export interface LexicalV2IndexSegment {
  /** What identifies each source's analysis; a segment may hold one key more than once. */
  keys: string[];
  /** Each source's search projection hash, as corpus preparation computed it. */
  projectionHashes: string[];
  /** Each source's count of exact terms over all its fields. */
  lengths: Uint32Array;
  /** Source `n` holds the fields numbered from `fieldStarts[n]` up to `fieldStarts[n + 1]`. */
  fieldStarts: Uint32Array;
  exact: TermTable;
  identifiers: TermTable;
}

export interface TermTable {
  /** Every term once, each between line breaks: a term holds only letters and digits. */
  words: string;
  /** Where each term starts in `words`. */
  starts: Uint32Array;
  /** Term `n` holds the postings from `offsets[n]` up to `offsets[n + 1]`. */
  offsets: Uint32Array;
  /** Pairs of a field number and the term's count in that field. */
  postings: Uint32Array;
}

/** Stands where a field of a segment has no counterpart in what is built from it. */
export const NO_FIELD = -1;
const SEPARATOR = "\n";

function termTable(terms: ReadonlyMap<string, readonly number[]>): TermTable {
  const starts = new Uint32Array(terms.size);
  const offsets = new Uint32Array(terms.size + 1);
  let size = 0;
  for (const pairs of terms.values()) size += pairs.length;
  const postings = new Uint32Array(size);
  let ordinal = 0;
  let start = SEPARATOR.length;
  let offset = 0;
  for (const [term, pairs] of terms) {
    starts[ordinal] = start;
    postings.set(pairs, offset);
    start += term.length + SEPARATOR.length;
    offset += pairs.length;
    offsets[++ordinal] = offset;
  }
  return {
    words: `${SEPARATOR}${[...terms.keys()].map((term) => term + SEPARATOR).join("")}`,
    starts,
    offsets,
    postings,
  };
}

/** The term that covers `position` of `words`. */
function termAt(table: TermTable, position: number): number {
  let low = 0;
  let high = table.starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (table.starts[middle]! <= position) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The number of the term in the table, or undefined when no field holds it. */
export function findTerm(table: TermTable, term: string): number | undefined {
  const at = table.words.indexOf(`${SEPARATOR}${term}${SEPARATOR}`);
  return at < 0 ? undefined : termAt(table, at + SEPARATOR.length);
}

/** The numbers of the terms that hold `part`, the term that is `part` itself included. */
export function* findTermsHolding(table: TermTable, part: string): Generator<number> {
  let at = table.words.indexOf(part);
  while (at >= 0) {
    yield termAt(table, at);
    at = table.words.indexOf(part, table.words.indexOf(SEPARATOR, at));
  }
}

export function termOf(table: TermTable, ordinal: number): string {
  const start = table.starts[ordinal]!;
  return table.words.slice(start, table.words.indexOf(SEPARATOR, start));
}

/** Collects sources, newly analyzed or taken from other segments, into one segment. */
export class LexicalV2SegmentBuilder {
  private readonly keys: string[] = [];
  private readonly projectionHashes: string[] = [];
  private readonly lengths: number[] = [];
  private readonly fieldStarts: number[] = [0];
  private readonly exact = new Map<string, number[]>();
  private readonly identifiers = new Map<string, number[]>();

  add(key: string, projectionHash: string, fields: readonly LexicalV2FieldAnalysis[]): void {
    const first = this.fieldStarts.at(-1)!;
    let length = 0;
    fields.forEach(({ exactFrequencies, identifierFrequencies }, index) => {
      for (const [term, count] of exactFrequencies) {
        length += count;
        postingsOf(this.exact, term).push(first + index, count);
      }
      for (const [term, count] of identifierFrequencies)
        postingsOf(this.identifiers, term).push(first + index, count);
    });
    this.addSource(key, projectionHash, length, fields.length);
  }

  /** Takes the sources of `segment` that `holds` accepts. */
  addFrom(segment: LexicalV2IndexSegment, holds: (source: number) => boolean): void {
    const fields = new Int32Array(segment.fieldStarts.at(-1)!).fill(NO_FIELD);
    segment.keys.forEach((key, source) => {
      if (!holds(source)) return;
      const from = segment.fieldStarts[source]!;
      const count = segment.fieldStarts[source + 1]! - from;
      const first = this.fieldStarts.at(-1)!;
      for (let index = 0; index < count; index++) fields[from + index] = first + index;
      this.addSource(key, segment.projectionHashes[source]!, segment.lengths[source]!, count);
    });
    addPostings(segment.exact, fields, this.exact);
    addPostings(segment.identifiers, fields, this.identifiers);
  }

  private addSource(key: string, projectionHash: string, length: number, fields: number): void {
    this.keys.push(key);
    this.projectionHashes.push(projectionHash);
    this.lengths.push(length);
    this.fieldStarts.push(this.fieldStarts.at(-1)! + fields);
  }

  build(): LexicalV2IndexSegment {
    return {
      keys: this.keys,
      projectionHashes: this.projectionHashes,
      lengths: Uint32Array.from(this.lengths),
      fieldStarts: Uint32Array.from(this.fieldStarts),
      exact: termTable(this.exact),
      identifiers: termTable(this.identifiers),
    };
  }
}

/** Adds a table's postings under the new field numbers; a term with none left is not added. */
function addPostings(table: TermTable, fields: Int32Array, terms: Map<string, number[]>): void {
  for (let ordinal = 0; ordinal < table.starts.length; ordinal++) {
    let postings: number[] | undefined;
    for (let at = table.offsets[ordinal]!; at < table.offsets[ordinal + 1]!; at += 2) {
      const field = fields[table.postings[at]!]!;
      if (field === NO_FIELD) continue;
      postings ??= postingsOf(terms, termOf(table, ordinal));
      postings.push(field, table.postings[at + 1]!);
    }
  }
}

function postingsOf(terms: Map<string, number[]>, term: string): number[] {
  let postings = terms.get(term);
  if (postings === undefined) terms.set(term, (postings = []));
  return postings;
}

function isTermTable(value: unknown): value is TermTable {
  const table = value as Partial<TermTable> | null | undefined;
  return (
    typeof table?.words === "string" &&
    table.starts instanceof Uint32Array &&
    table.offsets instanceof Uint32Array &&
    table.postings instanceof Uint32Array &&
    table.offsets.length === table.starts.length + 1 &&
    table.offsets.at(-1) === table.postings.length
  );
}

/** Whether a stored value has a segment's shape; its store vouches for the bytes themselves. */
export function isLexicalV2IndexSegment(value: unknown): value is LexicalV2IndexSegment {
  const segment = value as Partial<LexicalV2IndexSegment> | null | undefined;
  const { keys, projectionHashes, lengths, fieldStarts } = segment ?? {};
  return (
    Array.isArray(keys) &&
    Array.isArray(projectionHashes) &&
    keys.every((key) => typeof key === "string") &&
    projectionHashes.every((hash) => typeof hash === "string") &&
    lengths instanceof Uint32Array &&
    fieldStarts instanceof Uint32Array &&
    projectionHashes.length === keys.length &&
    lengths.length === keys.length &&
    fieldStarts.length === keys.length + 1 &&
    isTermTable(segment?.exact) &&
    isTermTable(segment?.identifiers)
  );
}
