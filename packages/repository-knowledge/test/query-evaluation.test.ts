import { describe, expect, it } from "vitest";

import {
  evaluateKnowledgeQuery,
  PreparedEntryTerms,
  type PreparedKnowledgeEntry,
  type PreparedKnowledgeQueryData,
} from "../src/query-evaluation.js";
import { rankedDocuments } from "../src/ranked-documents.js";

const HASH = `sha256:${"a".repeat(64)}`;

/** An entry whose search text counts its reads, so a test can see which entries a query read. */
function entry(conceptId: string, title: string, path: string, text: string) {
  const reads = { count: 0 };
  const value: PreparedKnowledgeEntry = {
    hit: {
      conceptId,
      title,
      path,
      ownership: "user",
      assurance: "unreviewed",
      freshness: "current",
      contentHash: HASH,
      byteCount: 1,
    },
    get searchText() {
      reads.count++;
      return text;
    },
    searchKey: `key-${conceptId}`,
    historical: false,
  };
  return { value, reads };
}

function prepared(
  entries: readonly PreparedKnowledgeEntry[],
  ranked: readonly string[],
): PreparedKnowledgeQueryData {
  return {
    coverage: {} as PreparedKnowledgeQueryData["coverage"],
    skippedForBudget: { count: 0, bytes: 0, classes: [] },
    retention: {} as PreparedKnowledgeQueryData["retention"],
    unsearchedDocuments: [],
    unstoredPreparationCaches: [],
    sourceSnapshotId: "snapshot",
    impactReportId: "impact",
    entries,
    entryTerms: new PreparedEntryTerms(),
    ranker: {
      engine: { id: "fixture", version: 1 },
      adapterBuildId: "fixture",
      rank: ({ limit }) =>
        ranked.slice(0, limit).map((conceptId, index) => ({ conceptId, score: 10 - index })),
    },
  };
}

describe("knowledge query evaluation with a ranker", () => {
  const runtime = entry("concept_runtime", "Runtime recovery", "docs/runtime.md", "Events replay.");
  const cache = entry("concept_cache", "Cache shards", "docs/cache.md", "Shards stay keyed.");

  it("names only the query terms a returned entry holds, from its title, path, or text", () => {
    const data = prepared([runtime.value, cache.value], ["concept_runtime", "concept_cache"]);

    const result = evaluateKnowledgeQuery(data, { query: "runtime replay shards zebra" });

    expect(result.hits.map((hit) => [hit.conceptId, hit.matchedTerms])).toEqual([
      ["concept_runtime", ["runtime", "replay"]],
      ["concept_cache", ["shards"]],
    ]);
  });

  it("returns a document canon names even unranked, but not one the query withholds", () => {
    const superseded = entry("concept_old", "Old", "docs/old.md", "Replaced.");
    const data = prepared(
      [runtime.value, cache.value, { ...superseded.value, historical: true }],
      ["concept_runtime"],
    );
    const canon = {
      named: [
        { path: "docs/old.md", weight: 2 },
        { path: "docs/cache.md", weight: 1 },
      ],
      nearby: [{ path: "docs/old.md", weight: 1 }],
    };

    const result = evaluateKnowledgeQuery(data, { query: "runtime replay", canon });

    expect(result.hits.map((hit) => hit.path)).toEqual(["docs/cache.md", "docs/runtime.md"]);
  });

  it("lists a document the request names first when the bounded query lost its name", () => {
    const old = { ...entry("concept_old", "Old", "docs/old.md", "Past.").value, historical: true };
    const data = prepared([runtime.value, cache.value, old], ["concept_runtime"]);
    const paths = (request?: string) =>
      evaluateKnowledgeQuery(data, {
        query: "runtime replay",
        ...(request === undefined ? {} : { request }),
      }).hits.map((hit) => hit.path);

    expect(paths("runtime replay cache.md old.md")).toEqual(["docs/cache.md", "docs/runtime.md"]);
    expect(paths()).toEqual(["docs/runtime.md"]);
  });

  it("names the documents the ranker had no room for, historical ones only when asked", () => {
    const old = { ...entry("concept_old", "Old", "docs/old.md", "Past.").value, historical: true };
    const data = prepared([runtime.value, cache.value, old], ["concept_runtime"]);
    const short = {
      ...data,
      ranker: { ...data.ranker!, leftOut: ["concept_cache", "concept_old"] },
    };
    const unsearched = (query: string) =>
      evaluateKnowledgeQuery(short, { query }).unsearchedDocuments;

    expect(unsearched("runtime")).toEqual([
      { reason: "search_corpus_limit", count: 1, paths: ["docs/cache.md"] },
    ]);
    expect(unsearched("historical runtime")).toEqual([
      { reason: "search_corpus_limit", count: 2, paths: ["docs/cache.md", "docs/old.md"] },
    ]);
  });

  it("gives the ranker current documents before historical ones", () => {
    const old = { ...runtime.value, historical: true };
    expect(rankedDocuments([old, cache.value]).map(({ conceptId }) => conceptId)).toEqual([
      "concept_cache",
      "concept_runtime",
    ]);
  });

  it("orders a short page like a long one when canon joins the search", () => {
    const layout = entry("concept_layout", "Layout", "docs/layout.md", "Folders.");
    const data = prepared(
      [runtime.value, cache.value, layout.value],
      ["concept_runtime", "concept_cache", "concept_layout"],
    );
    // Rank 3 counts as 1.2. Taken as unranked after a page of one, it would count as 0.8.
    const canon = { named: [], nearby: [{ path: "docs/layout.md", weight: 0.6 }] };
    const first = (limit: number) =>
      evaluateKnowledgeQuery(data, { query: "runtime", canon, limit }).hits[0]!.path;

    expect([first(1), first(3)]).toEqual(["docs/runtime.md", "docs/runtime.md"]);
  });

  it("reads only the entries a query returns, and each one once across queries", () => {
    const returned = entry("concept_returned", "Returned", "docs/returned.md", "Kept text.");
    const skipped = entry("concept_skipped", "Skipped", "docs/skipped.md", "Other text.");
    const data = prepared([returned.value, skipped.value], ["concept_returned"]);

    evaluateKnowledgeQuery(data, { query: "kept" });
    evaluateKnowledgeQuery(data, { query: "returned text" });

    expect([returned.reads.count, skipped.reads.count]).toEqual([1, 0]);
  });
});
