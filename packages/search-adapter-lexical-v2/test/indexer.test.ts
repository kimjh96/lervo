import { describe, expect, it } from "vitest";

import { verifySearchEvaluationEngineContract, type SearchSourceInput } from "@lervo/search";

import {
  LEXICAL_V2_ADAPTER_BUILD_ID,
  LEXICAL_V2_SEARCH_ENGINE,
  LexicalV2SearchIndex,
  LexicalV2FieldAnalysisCache,
  lexicalV2SearchEvaluationEngine,
} from "../src/index.js";

const HASH_A = `sha256:${"a".repeat(64)}`;
const HASH_B = `sha256:${"b".repeat(64)}`;
const HASH_C = `sha256:${"c".repeat(64)}`;

const sources: SearchSourceInput[] = [
  {
    kind: "document",
    sourceId: "doc_runtime",
    contentHash: HASH_A,
    path: "docs/runtime.md",
    title: "Runtime recovery",
    labels: ["execution"],
    text: "Interrupted execution recovers from canonical events.",
  },
  {
    kind: "document",
    sourceId: "doc_adapter",
    contentHash: HASH_B,
    path: "docs/searchAdapterBuildId.md",
    title: "SearchAdapterBuildId contract",
    labels: ["search-adapter"],
    text: "Every adapter build identity is content bound and replayable.",
  },
  {
    kind: "document",
    sourceId: "doc_normalization",
    contentHash: HASH_C,
    path: "docs/normalization.md",
    title: "Document normalization",
    labels: ["documents"],
    text: "Normalize reviewed documents before compilation.",
  },
];

describe("lexical v2 search evaluation adapter", () => {
  it("passes the shared deterministic engine contract", async () => {
    await expect(
      verifySearchEvaluationEngineContract({
        engine: lexicalV2SearchEvaluationEngine,
        sources,
        queries: ["runtime recovery", "searchAdapterBuildId", "normalizing documents"],
      }),
    ).resolves.toMatchObject({
      engine: LEXICAL_V2_SEARCH_ENGINE,
      adapterBuildId: LEXICAL_V2_ADAPTER_BUILD_ID,
      checkedQueries: 3,
    });
  });

  it("splits camel-case identifiers without adding a raw-query field", () => {
    const response = new LexicalV2SearchIndex(sources).search("searchAdapterBuildId", 10);
    const separated = new LexicalV2SearchIndex(sources).search("search_adapter_build_id", 10);

    expect(response.hits[0]?.source.sourceId).toBe("doc_adapter");
    expect(separated.hits[0]?.source.sourceId).toBe("doc_adapter");
    expect(response.hits[0]?.matchedFields).toEqual(expect.arrayContaining(["path", "title"]));
    expect(response).not.toHaveProperty("query");
  });

  it("matches identifier components against ordinary document terms", () => {
    const response = new LexicalV2SearchIndex(sources).search("runtime-recovery", 10);

    expect(response.hits[0]?.source.sourceId).toBe("doc_runtime");
  });

  it("uses bounded trigrams for morphology variation", () => {
    const response = new LexicalV2SearchIndex(sources).search("normalizing", 10);

    expect(response.hits[0]?.source.sourceId).toBe("doc_normalization");
    expect(response.hits.every((hit) => Number.isSafeInteger(hit.score) && hit.score > 0)).toBe(
      true,
    );
  });

  it("compares a query term inside a word against the field's normalized text", () => {
    // Both documents hold "steps", so both are candidates, and every other branch scores them the
    // same. Only the phrase branch finds "cach" inside "PRECACHING", and only on normalized text;
    // without it the tie falls to source order and doc_a comes first.
    const document = (sourceId: string, text: string): SearchSourceInput => ({
      kind: "document",
      sourceId,
      contentHash: HASH_A,
      path: `docs/${sourceId}.md`,
      title: "Steps",
      labels: [],
      text,
    });
    const index = new LexicalV2SearchIndex([
      document("doc_a", "RECOUNTING STEPS"),
      document("doc_b", "PRECACHING STEPS"),
    ]);

    expect(index.search("steps cach", 10).hits.map((hit) => hit.source.sourceId)).toEqual([
      "doc_b",
      "doc_a",
    ]);
  });

  it("weighs phrase-branch terms by rarity and document length, not by repetition", () => {
    // ADR-0852 §8: a long document that repeats a common word must not win the phrase branch over
    // a short one holding the query's rare word.
    const document = (sourceId: string, text: string): SearchSourceInput => ({
      kind: "document",
      sourceId,
      contentHash: HASH_A,
      path: `docs/${sourceId}.md`,
      title: "Notes",
      labels: [],
      text,
    });
    const index = new LexicalV2SearchIndex([
      document("doc_long", `${"work record notes ".repeat(300)}end`),
      document("doc_short", "The work link wakes a record."),
      ...["a", "b", "c", "d", "e"].map((name) => document(`doc_${name}`, "work notes")),
    ]);

    expect(index.search("work link", 2).hits.map((hit) => hit.source.sourceId)).toEqual([
      "doc_short",
      "doc_long",
    ]);
  });

  describe("the phrase branch alone puts doc_q first where every other branch ties or favors doc_p", () => {
    // Each case gives doc_p and doc_q the same score in every other branch, or one that favors
    // doc_p, which also comes first by source order. doc_q comes first only when the phrase branch
    // weighs what the case names (ADR-0852 §8, Bora on #1946).
    const document = (sourceId: string, text: string): SearchSourceInput => ({
      kind: "document",
      sourceId,
      contentHash: HASH_A,
      path: `docs/${sourceId}.md`,
      title: "Notes",
      labels: [],
      text,
    });
    const order = (index: LexicalV2SearchIndex, query: string): string[] =>
      index
        .search(query, 50)
        .hits.map((hit) => hit.source.sourceId)
        .filter((sourceId) => sourceId === "doc_p" || sourceId === "doc_q");
    const fillers = (count: number, text: string): SearchSourceInput[] =>
      Array.from({ length: count }, (_, at) => document(`doc_filler_${String(at)}`, text));

    it("a term found inside a word counts by its rarity", () => {
      // Both hold "anchor"; doc_p holds the common word inside a word, doc_q the rare one. Only
      // the phrase branch reads words inside words.
      const index = new LexicalV2SearchIndex([
        document("doc_p", "anchor xcommonx"),
        document("doc_q", "anchor xrarex"),
        document("doc_rare", "rare"),
        ...fillers(8, "common"),
      ]);

      expect(order(index, "anchor rare common")).toEqual(["doc_q", "doc_p"]);
    });

    it("a term counts less in a longer document", () => {
      // doc_p holds the common word twice, so every other branch puts it first despite its length.
      // Both hold the rare word once, inside a word, which only the phrase branch reads; doc_q
      // comes first only when that branch discounts doc_p's rare word by its length.
      const index = new LexicalV2SearchIndex([
        document("doc_p", `common common xrarex ${"filler ".repeat(20)}end`),
        document("doc_q", "common xrarex filler"),
        document("doc_rare", "rare"),
        ...fillers(20, `common ${"filler ".repeat(5)}end`),
      ]);

      expect(order(index, "common rare")).toEqual(["doc_q", "doc_p"]);
    });

    it("the whole phrase is as rare as its rarest term", () => {
      // doc_p repeats the common word, which every other branch rewards; only doc_q holds the
      // phrase. Taken at the common word's rarity, the phrase would not outweigh the repetition.
      const index = new LexicalV2SearchIndex([
        document("doc_p", `rare neutral ${"common ".repeat(19)}end`),
        document("doc_q", `rare common ${"neutral ".repeat(19)}end`),
        ...fillers(20, "common"),
      ]);

      expect(order(index, "rare common")).toEqual(["doc_q", "doc_p"]);
    });
  });

  it("does not pretend that character similarity provides cross-language recall", () => {
    expect(new LexicalV2SearchIndex(sources).search("배포 승인", 10).hits).toEqual([]);
  });

  it("rejects invalid limits through the shared query contract", () => {
    const index = new LexicalV2SearchIndex(sources);
    expect(() => index.search("runtime", 0)).toThrow(/result limit/);
    expect(() => index.search("runtime", 51)).toThrow(/result limit/);
  });

  it("reuses unchanged fields while preserving complete ranking, scores, metadata and negative results", () => {
    const queries = [
      "runtime recovery",
      "searchAdapterBuildId",
      "search_adapter_build_id",
      "normalizing",
      "Runtime  RECOVERY",
      "배포 승인",
      "qzxvnjkqzvnmqjkx",
    ];
    const full = new LexicalV2SearchIndex(sources);
    const cold = new LexicalV2FieldAnalysisCache();
    const first = new LexicalV2SearchIndex(sources, { fieldCache: cold });
    const persisted = structuredClone(cold.snapshot()) as { entries: unknown[] };
    expect(JSON.stringify(persisted)).not.toContain(sources[0]!.text);
    const warm = new LexicalV2FieldAnalysisCache(persisted);
    const second = new LexicalV2SearchIndex(sources, { fieldCache: warm });
    for (const query of queries) {
      expect(first.search(query)).toEqual(full.search(query));
      expect(second.search(query)).toEqual(full.search(query));
    }
    expect(warm.statistics.analyzedFields).toBe(0);
    expect(warm.snapshot()).toBeNull();
    expect(second.search("qzxvnjkqzvnmqjkx").hits).toEqual([]);

    const edited = [
      { ...sources[0]!, title: "Changed runtime contract", text: "recovery ".repeat(100) },
      sources[2]!,
    ];
    const incremental = new LexicalV2FieldAnalysisCache(persisted);
    const changed = new LexicalV2SearchIndex(edited, { fieldCache: incremental });
    const rebuilt = new LexicalV2SearchIndex(edited);
    for (const query of queries) expect(changed.search(query)).toEqual(rebuilt.search(query));
    expect(incremental.statistics.analyzedFields).toBe(4);
    const compacted = incremental.snapshot() as { entries: unknown[] };
    expect(compacted.entries.length).toBeLessThan(persisted.entries.length);
  });

  it("rebuilds malformed field data and incompatible builds from the current input", () => {
    const cold = new LexicalV2FieldAnalysisCache();
    const full = new LexicalV2SearchIndex(sources, { fieldCache: cold });
    const broken = structuredClone(cold.snapshot()) as {
      header: { build: string };
      entries: Array<[string, [string, Array<[Map<string, number>, Map<string, number>]>]]>;
    };
    const frequencies = broken.entries[0]![1][1][0]![0];
    frequencies.set(frequencies.keys().next().value!, 0);
    for (const snapshot of [
      broken,
      { ...broken, header: { build: "old-analysis" } },
      { header: { build: "invalid" } },
      { build: "lexical-v2-field-analysis-v3", entries: broken.entries },
      { header: { build: "lexical-v2-field-analysis-v2" }, entries: broken.entries },
      {
        ...broken,
        entries: structuredClone(cold.snapshot()!.entries).map(([key, [hash, fields]]) => [
          key,
          [hash, fields.slice(1)],
        ]),
      },
    ]) {
      const cache = new LexicalV2FieldAnalysisCache(snapshot);
      const recovered = new LexicalV2SearchIndex(sources, { fieldCache: cache });
      expect(recovered.search("runtime recovery")).toEqual(full.search("runtime recovery"));
      expect(cache.statistics.analyzedFields).toBeGreaterThan(0);
    }
  });

  it("recalls a keyed source without reading its text and analyzes it again when its key changes", () => {
    const keyed = sources.map((source, index) => ({ ...source, projectionKey: `key-${index}` }));
    const full = new LexicalV2SearchIndex(sources);
    const cold = new LexicalV2FieldAnalysisCache();
    expect(cold.recall("key-0")).toBeUndefined();
    const first = new LexicalV2SearchIndex(keyed, { fieldCache: cold });
    expect(first.indexId).toBe(full.indexId);
    const persisted = structuredClone(cold.snapshot());

    const warm = new LexicalV2FieldAnalysisCache(persisted);
    expect(warm.recall("key-0")).toMatch(/^sha256:/);
    const textless = keyed.map((source) => ({ ...source, text: "\u0001" }));
    const second = new LexicalV2SearchIndex(textless, { fieldCache: warm });
    expect(second.indexId).toBe(full.indexId);
    expect(second.search("runtime recovery").hits).toEqual(full.search("runtime recovery").hits);
    expect(warm.statistics.analyzedFields).toBe(0);
    expect(warm.snapshot()).toBeNull();

    const rekeyed = new LexicalV2FieldAnalysisCache(persisted);
    const edited = [{ ...keyed[0]!, projectionKey: "key-0-edited", text: "recovery ".repeat(50) }];
    const changed = new LexicalV2SearchIndex(edited, { fieldCache: rekeyed });
    const rebuilt = new LexicalV2SearchIndex([{ ...sources[0]!, text: "recovery ".repeat(50) }]);
    expect(changed.indexId).toBe(rebuilt.indexId);
    expect(changed.search("recovery")).toEqual(rebuilt.search("recovery"));
    expect(rekeyed.statistics.analyzedFields).toBe(4);
    expect(
      () =>
        new LexicalV2SearchIndex(
          [{ ...edited[0]!, projectionKey: "key-unknown", text: "\u0001" }],
          {
            fieldCache: new LexicalV2FieldAnalysisCache(persisted),
          },
        ),
    ).toThrow("content contract");
  });
});

describe("a search scoped to documents (ADR-0906)", () => {
  const source = (sourceId: string, text: string): SearchSourceInput => ({
    kind: "document",
    sourceId,
    contentHash: HASH_A,
    path: `docs/${sourceId}.md`,
    title: sourceId,
    labels: [],
    text,
  });
  // More strong sources than a branch ranks, and one weak match behind them.
  const strong = Array.from({ length: 120 }, (_, index) =>
    source(`part${index}`, "zebra zebra zebra"),
  );
  const index = new LexicalV2SearchIndex([
    ...strong,
    source("weak", `zebra ${"plain words ".repeat(40)}`),
  ]);
  const found = (scope: Parameters<LexicalV2SearchIndex["search"]>[2]) =>
    index.search("zebra", 5, scope).hits.map((hit) => hit.source.sourceId);

  it("counts a document's sources as one, so they push no other document out", () => {
    const documentOf = new Map(strong.map(({ sourceId }) => [sourceId, "long"]));
    expect(found({ documentOf })).toEqual(["part0", "weak"]);
  });

  it("gives withheld sources no place in a branch", () => {
    expect(found({ excludeSourceIds: new Set(strong.map(({ sourceId }) => sourceId)) })).toEqual([
      "weak",
    ]);
  });

  it("returns a document as the source that matched best", () => {
    const parts = new LexicalV2SearchIndex([
      source("a", `quokka ${"plain words ".repeat(40)}`),
      source("b", "quokka quokka habitat"),
    ]);
    const documentOf = new Map([
      ["a", "long"],
      ["b", "long"],
    ]);
    const { hits } = parts.search("quokka habitat", 5, { documentOf });
    expect(hits.map((hit) => hit.source.sourceId)).toEqual(["b"]);
  });
});
