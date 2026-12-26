import { describe, expect, it } from "vitest";

import type { SearchSourceInput } from "@lervo/search";

import { LexicalV2IndexSegments, LexicalV2SearchIndex } from "../src/index.js";

const HASH = `sha256:${"a".repeat(64)}`;
const WORDS = ["runtime", "recovery", "SearchAdapterBuildId", "adapter", "규칙을", "규칙", "run"];

/** Sources whose words overlap whole, inside one another, and as parts of identifiers. */
const sources = Array.from({ length: 40 }, (_, index): SearchSourceInput => ({
  kind: "document",
  sourceId: `doc_${index}`,
  contentHash: HASH,
  path: `docs/${WORDS[index % 5]}-${index}.md`,
  title: `${WORDS[index % 7]} ${WORDS[(index * 3) % 7]} note`,
  labels: index % 4 === 0 ? [] : [WORDS[(index + 2) % 7]!, `group${index % 3}`],
  text: Array.from({ length: 5 + index }, (_, at) => WORDS[(index * at + at) % 7]).join(" "),
}));
const queries = [
  "runtime recovery",
  "recovery runtime",
  "Adapter",
  "build id",
  "searchAdapterBuildId",
  "규칙",
  "runtme",
  "group1 run",
  "docs/runtime-0.md",
  "qzxvnjkqzvnmqjkx",
];

type Snapshot = NonNullable<ReturnType<LexicalV2IndexSegments["snapshot"]>>;

function indexed(input: readonly SearchSourceInput[], stored: unknown = null) {
  const segments = new LexicalV2IndexSegments(structuredClone(stored));
  const index = new LexicalV2SearchIndex(input, { segments });
  return { index, segments, snapshot: segments.snapshot() };
}

function expectSameAnswers(
  index: LexicalV2SearchIndex,
  input: readonly SearchSourceInput[],
  asked: readonly string[] = queries,
): void {
  const fresh = new LexicalV2SearchIndex(input);
  for (const query of asked) expect(index.search(query, 50)).toEqual(fresh.search(query, 50));
}

function edited(index: number): SearchSourceInput {
  return { ...sources[index]!, title: "Changed recovery contract", text: "recovery ".repeat(9) };
}

const stored = indexed(sources).snapshot!;

describe("a search over stored index segments", () => {
  it("answers from the stored index alone and has nothing to store again", () => {
    const { index, segments, snapshot } = indexed(sources, stored);
    expect(segments.statistics).toEqual({ reusedSources: 40, analyzedSources: 0 });
    expect(snapshot).toBeNull();
    expectSameAnswers(index, sources);
  });

  it("stores no text", () => {
    expect(JSON.stringify(stored)).not.toContain(sources[9]!.text);
  });

  it("analyzes only an edited source and adds it as a segment, keeping the large one", () => {
    const input = sources.with(3, edited(3));
    const { index, segments, snapshot } = indexed(input, stored);
    expect(segments.statistics).toEqual({ reusedSources: 39, analyzedSources: 1 });
    expect(snapshot!.entries).toHaveLength(2);
    expect(snapshot!.entries[0]).toEqual(stored.entries[0]);
    expect(snapshot!.entries[1]![1].keys).toHaveLength(1);
    expectSameAnswers(index, input);
    expectSameAnswers(indexed(input, snapshot).index, input);
  });

  it("finds nothing of a removed source", () => {
    const input = sources.filter((_, index) => index % 9 !== 0);
    const { index, segments } = indexed(input, stored);
    expect(segments.statistics.analyzedSources).toBe(0);
    expectSameAnswers(index, input);
  });

  it("merges segments so that each stays at least twice the next, through many edits", () => {
    let input = sources.slice(0, 20);
    let snapshot: Snapshot = indexed(input).snapshot!;
    let analyzed = 0;
    for (let step = 0; step < 20; step++) {
      input = [...input.with(step, edited(step)), sources[20 + step]!];
      const next = indexed(input, snapshot);
      analyzed += next.segments.statistics.analyzedSources;
      snapshot = next.snapshot!;
      const sizes = snapshot.entries.map(([, { lengths }]) => lengths.reduce((a, b) => a + b, 0));
      sizes.slice(1).forEach((size, at) => expect(sizes[at]).toBeGreaterThanOrEqual(2 * size));
      expectSameAnswers(next.index, input, queries.slice(0, 4));
    }
    expect(analyzed).toBe(40);
    const { index, segments } = indexed(input, snapshot);
    expect(segments.statistics.analyzedSources).toBe(0);
    expectSameAnswers(index, input);
  });

  it("drops a segment once the corpus holds none of its sources", () => {
    const { snapshot } = indexed([...sources, { ...edited(3), sourceId: "doc_more" }], stored);
    expect(snapshot!.entries).toHaveLength(2);
    expect(indexed(sources, snapshot).snapshot).toEqual(stored);
  });

  it("rewrites a segment once most of it belongs to sources the corpus no longer holds", () => {
    const kept = sources.slice(0, 4);
    const { snapshot } = indexed(kept, stored);
    expect(snapshot!.entries).toHaveLength(1);
    const [, segment] = snapshot!.entries[0]!;
    expect(segment.keys).toHaveLength(4);
    // Only the held sources' terms remain: the last sources are the only ones named so.
    expect(segment.exact.words).not.toContain("\n39\n");
    expectSameAnswers(indexed(kept, snapshot).index, kept);
  });

  it("holds two sources of the same content as two sources", () => {
    const twin = { ...sources[1]!, sourceId: "doc_twin" };
    const input = [...sources, twin];
    const first = indexed(input, stored);
    expect(first.segments.statistics).toEqual({ reusedSources: 40, analyzedSources: 1 });
    expectSameAnswers(first.index, input);
    const second = indexed(input, first.snapshot);
    expect(second.segments.statistics).toEqual({ reusedSources: 41, analyzedSources: 0 });
    expectSameAnswers(second.index, input);
  });

  it("builds again from the current sources when the stored index cannot be read", () => {
    const [[key, segment]] = stored.entries as [Snapshot["entries"][number]];
    const table = segment.exact;
    const broken: [string, unknown][] = [
      ["another build", { ...stored, header: { build: "old" } }],
      ["no entries", { header: stored.header }],
      ["an entry of another shape", { ...stored, entries: [null] }],
      ["a key that is no text", { ...stored, entries: [[1, segment]] }],
      ...(
        [
          { keys: [...segment.keys.slice(1), 1] },
          { projectionHashes: segment.projectionHashes.slice(1) },
          { projectionHashes: segment.projectionHashes.map(() => 1) },
          { lengths: segment.lengths.slice(1) },
          { lengths: [...segment.lengths] },
          { fieldStarts: segment.fieldStarts.slice(1) },
          { identifiers: undefined },
          { exact: { ...table, words: 1 } },
          { exact: { ...table, starts: table.starts.slice(1) } },
          { exact: { ...table, postings: table.postings.slice(2) } },
        ] as object[]
      ).map((change): [string, unknown] => [
        JSON.stringify(Object.keys(change)),
        { ...stored, entries: [[key, { ...segment, ...change }]] },
      ]),
    ];
    for (const [name, snapshot] of broken) {
      const recovered = indexed(sources, snapshot);
      expect(recovered.segments.statistics.analyzedSources, name).toBe(40);
      expect(recovered.snapshot, name).toEqual(stored);
      expectSameAnswers(recovered.index, sources, queries.slice(0, 1));
    }
  });
});

describe("a source with a projection key", () => {
  const keyed = sources.map((source, index) => ({ ...source, projectionKey: `key-${index}` }));
  const snapshot = indexed(keyed).snapshot!;

  it("is recalled without its text being read", () => {
    expect(new LexicalV2IndexSegments().recall("key-0")).toBeUndefined();
    expect(new LexicalV2IndexSegments(snapshot).recall("key-0")).toMatch(/^sha256:/u);
    const unread = keyed.map((source) => ({ ...source, text: "\u0001" }));
    const { index, segments } = indexed(unread, snapshot);
    expect(segments.statistics.analyzedSources).toBe(0);
    expect(index.indexId).toBe(new LexicalV2SearchIndex(sources).indexId);
    // One word is its own phrase, so no text is read to rank it.
    const fresh = new LexicalV2SearchIndex(sources);
    for (const word of ["recovery", "adapter", "run", "규칙"])
      expect(index.search(word, 50).hits).toEqual(fresh.search(word, 50).hits);
  });

  it("is analyzed again when its key changes, and checked when its key is unknown", () => {
    const input = keyed.with(0, { ...edited(0), projectionKey: "key-0-edited" });
    const { index, segments } = indexed(input, snapshot);
    expect(segments.statistics.analyzedSources).toBe(1);
    expectSameAnswers(index, sources.with(0, edited(0)));
    const unknown = [{ ...keyed[0]!, projectionKey: "key-unknown", text: "\u0001" }];
    expect(() => indexed(unknown, snapshot)).toThrow("content contract");
  });

  it("is analyzed again when its key was held with another number of fields", () => {
    const input = keyed.with(1, { ...keyed[1]!, labels: [] });
    const { index, segments } = indexed(input, snapshot);
    expect(segments.statistics.analyzedSources).toBe(1);
    expect(index.search("recovery").hits).toEqual(
      new LexicalV2SearchIndex(sources.with(1, { ...sources[1]!, labels: [] })).search("recovery")
        .hits,
    );
  });
});
