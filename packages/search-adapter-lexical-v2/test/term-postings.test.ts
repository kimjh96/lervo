import { describe, expect, it } from "vitest";

import { analyzeLexicalV2Field, type LexicalV2IndexedField } from "../src/features.js";
import { LexicalV2TermPostings } from "../src/term-postings.js";

function fields(...items: [name: "title" | "path" | "text", value: string, weight: number][]) {
  return items
    .map(([name, value, weight]) => analyzeLexicalV2Field(name, value, weight))
    .filter((item): item is LexicalV2IndexedField => item !== null);
}

const sources = [
  { fields: fields(["title", "Cache shards", 12], ["text", "cache cache store", 2]) },
  { fields: fields(["title", "Runtime", 12], ["text", "no match here", 2]) },
  { fields: fields(["path", "docs/preparationCache.md", 8], ["text", "a cache", 2]) },
];

/** Sources whose exact frequencies count each read, by lookup or by walking a field's frequencies. */
function countedSources() {
  const reads = { count: 0 };
  class CountedFrequencies extends Map<string, number> {
    override get(term: string) {
      reads.count++;
      return super.get(term);
    }
    override *[Symbol.iterator](): MapIterator<[string, number]> {
      for (const entry of super.entries()) {
        reads.count++;
        yield entry;
      }
    }
  }
  const counted = sources.map((source) => ({
    fields: source.fields.map((field) => ({
      ...field,
      exactFrequencies: new CountedFrequencies(field.exactFrequencies),
    })),
  }));
  const fieldCount = counted.reduce((sum, source) => sum + source.fields.length, 0);
  const entries = counted.reduce(
    (sum, source) =>
      sum + source.fields.reduce((inner, field) => inner + field.exactFrequencies.size, 0),
    0,
  );
  return { reads, counted, fieldCount, entries };
}

describe("lexical term postings", () => {
  it("sums each source's frequency times field weight, in source order", () => {
    const postings = new LexicalV2TermPostings(sources);
    expect([...postings.get("cache", "exactFrequencies")]).toEqual([
      [0, 1 * 12 + 2 * 2],
      [2, 1 * 2],
    ]);
  });

  it("reads identifier parts apart from exact terms", () => {
    const postings = new LexicalV2TermPostings(sources);
    expect([...postings.get("preparation", "identifierFrequencies")]).toEqual([[2, 8]]);
    expect(postings.get("preparation", "exactFrequencies").size).toBe(0);
  });

  it("returns an empty map for a term no source holds, and the same map when asked again", () => {
    const postings = new LexicalV2TermPostings(sources);
    expect(postings.get("absent", "exactFrequencies").size).toBe(0);
    expect(postings.get("cache", "exactFrequencies")).toBe(
      postings.get("cache", "exactFrequencies"),
    );
  });

  it("builds every term's postings once single-term reads would cost more, with equal results", () => {
    const { reads, counted, fieldCount, entries } = countedSources();
    const postings = new LexicalV2TermPostings(counted);
    const terms = ["cache", "store", "runtime", "match", "docs", "preparationcache"];
    const absent = Array.from({ length: 50 }, (_, index) => `absent${index}`);

    for (const term of [...terms, ...absent]) postings.get(term, "exactFrequencies");

    expect(reads.count).toBeLessThanOrEqual(2 * entries + fieldCount);
    const single = new LexicalV2TermPostings(sources);
    for (const term of [...terms, ...absent]) {
      expect([...postings.get(term, "exactFrequencies")]).toEqual([
        ...single.get(term, "exactFrequencies"),
      ]);
    }
  });

  it("reads one frequency per field for a term while single reads cost less than a full build", () => {
    const { reads, counted, fieldCount, entries } = countedSources();
    const postings = new LexicalV2TermPostings(counted);
    expect(fieldCount).toBeLessThan(entries);

    postings.get("cache", "exactFrequencies");

    expect(reads.count).toBe(fieldCount);
  });

  it("does not keep a term no source holds, so asking for it again reads the fields again", () => {
    const { reads, counted, fieldCount, entries } = countedSources();
    const postings = new LexicalV2TermPostings(counted);
    expect(2 * fieldCount).toBeLessThanOrEqual(entries);

    postings.get("absent", "exactFrequencies");
    postings.get("absent", "exactFrequencies");

    expect(reads.count).toBe(2 * fieldCount);
  });
});
