import { describe, expect, it } from "vitest";

import {
  evaluateKnowledgeQuery,
  PreparedEntryTerms,
  type PreparedKnowledgeEntry,
  type PreparedKnowledgeQueryData,
} from "../src/query-evaluation.js";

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

  it("reads only the entries a query returns, and each one once across queries", () => {
    const returned = entry("concept_returned", "Returned", "docs/returned.md", "Kept text.");
    const skipped = entry("concept_skipped", "Skipped", "docs/skipped.md", "Other text.");
    const data = prepared([returned.value, skipped.value], ["concept_returned"]);

    evaluateKnowledgeQuery(data, { query: "kept" });
    evaluateKnowledgeQuery(data, { query: "returned text" });

    expect([returned.reads.count, skipped.reads.count]).toEqual([1, 0]);
  });
});
