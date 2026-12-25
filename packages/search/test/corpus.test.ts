import { describe, expect, it } from "vitest";

import {
  prepareSearchCorpus,
  SEARCH_MAX_SOURCE_CHARACTERS,
  SEARCH_MAX_SOURCES,
  SEARCH_MAX_TOTAL_CHARACTERS,
  searchSourcesWithinCorpus,
  type SearchSourceInput,
} from "../src/index.js";

const source = (sourceId: string, text: string): SearchSourceInput => ({
  kind: "document",
  sourceId,
  contentHash: `sha256:${"a".repeat(64)}`,
  labels: [],
  text,
});
const group = (id: string, count: number, text: string) => ({
  id,
  sources: Array.from({ length: count }, (_, index) => source(`${id}-${index}`, text)),
});
const ids = (groups: readonly { id: string }[]) => groups.map(({ id }) => id);

describe("the sources one corpus can hold", () => {
  it("leaves a group over the character bound out whole and takes the ones after it", () => {
    const full = "x".repeat(SEARCH_MAX_SOURCE_CHARACTERS);
    const most = SEARCH_MAX_TOTAL_CHARACTERS / SEARCH_MAX_SOURCE_CHARACTERS;
    const { held, leftOut } = searchSourcesWithinCorpus([
      group("first", most - 1, full),
      group("large", 2, full),
      group("last", 1, full),
      group("over", 1, "x"),
    ]);
    expect(ids(held)).toEqual(["first", "last"]);
    expect(ids(leftOut)).toEqual(["large", "over"]);
    expect(() => prepareSearchCorpus(held.flatMap(({ sources }) => sources))).not.toThrow();
  });

  it("holds no more sources than a corpus accepts", () => {
    const { held, leftOut } = searchSourcesWithinCorpus([
      group("many", SEARCH_MAX_SOURCES - 1, "x"),
      group("two", 2, "x"),
      group("one", 1, "x"),
    ]);
    expect(ids(held)).toEqual(["many", "one"]);
    expect(ids(leftOut)).toEqual(["two"]);
    expect(() => prepareSearchCorpus(held.flatMap(({ sources }) => sources))).not.toThrow();
  });
});
