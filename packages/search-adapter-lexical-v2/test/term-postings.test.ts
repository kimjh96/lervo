import { describe, expect, it } from "vitest";

import { analyzeLexicalV2Field, type LexicalV2IndexedField } from "../src/features.js";
import { LexicalV2TermPostings } from "../src/term-postings.js";

function fields(...items: [name: "title" | "path" | "text", value: string, weight: number][]) {
  return items
    .map(([name, value, weight]) => analyzeLexicalV2Field(name, value, weight))
    .filter((item): item is LexicalV2IndexedField => item !== null);
}

describe("lexical term postings", () => {
  const sources = [
    { fields: fields(["title", "Cache shards", 12], ["text", "cache cache store", 2]) },
    { fields: fields(["title", "Runtime", 12], ["text", "no match here", 2]) },
    { fields: fields(["path", "docs/preparationCache.md", 8], ["text", "a cache", 2]) },
  ];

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
});
