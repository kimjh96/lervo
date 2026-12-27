import { describe, expect, it } from "vitest";

import {
  canonicalHash,
  prepareSearchCorpus,
  safeRepositoryPath,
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

describe("a prepared corpus", () => {
  it("orders its sources by key and names them by the canonical hash of its index", () => {
    const inputs: SearchSourceInput[] = [
      { ...source("b", "둘째 “text”\u2028"), path: "docs/둘째.md", title: "Second" },
      { ...source("c", "third"), labels: ["z", "a"] },
      { ...source("a", "\ud800 first"), kind: "skill", path: "docs/a.md" },
      { ...source("a", "first"), path: "docs/a.md" },
    ];
    const corpus = prepareSearchCorpus(inputs);
    expect(corpus.sources.map(({ kind, sourceId }) => `${kind} ${sourceId}`)).toEqual([
      "skill a",
      "document a",
      "document b",
      "document c",
    ]);
    expect(corpus.indexSources.map(({ sourceId }) => sourceId)).toEqual(["a", "a", "b", "c"]);
    expect(corpus.corpusDigest).toBe(canonicalHash(corpus.indexSources));
    expect(prepareSearchCorpus([...inputs].reverse()).corpusDigest).toBe(corpus.corpusDigest);
  });

  it("counts every label toward the character bound", () => {
    const label = "x".repeat(100);
    const labelled = (count: number) => ({
      ...source("labelled", "x".repeat(SEARCH_MAX_SOURCE_CHARACTERS)),
      labels: Array.from({ length: count }, (_, index) => `${label}${index}`),
    });
    const most = SEARCH_MAX_TOTAL_CHARACTERS / SEARCH_MAX_SOURCE_CHARACTERS;
    const rest = group("full", most - 1, "x".repeat(SEARCH_MAX_SOURCE_CHARACTERS));
    const { held, leftOut } = searchSourcesWithinCorpus([
      rest,
      { id: "labelled", sources: [labelled(1)] },
      { id: "plain", sources: [labelled(0)] },
    ]);
    expect(ids(held)).toEqual(["full", "plain"]);
    expect(ids(leftOut)).toEqual(["labelled"]);
  });
});

describe("a safe repository path", () => {
  it.each(["a", "a/b.md", ".lervo/x", "...", "a/...", "..a/b", "a./b..", "a/.b", "a b/ü.md"])(
    "accepts %j",
    (path) => expect(safeRepositoryPath(path)).toBe(true),
  );

  it.each([
    "",
    ".",
    "..",
    "/",
    "/a",
    "a/",
    "a//b",
    "./a",
    "../a",
    "a/.",
    "a/..",
    "a/./b",
    "a/../b",
  ])("refuses %j", (path) => expect(safeRepositoryPath(path)).toBe(false));

  it("refuses a drive, a backslash, and a path over the length bound", () => {
    for (const path of ["C:a", "a\\b", "a".repeat(501)])
      expect(safeRepositoryPath(path)).toBe(false);
    expect(safeRepositoryPath("a".repeat(500))).toBe(true);
  });
});
