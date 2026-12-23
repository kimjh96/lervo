import { MAX_CONTEXT_SOURCE_BYTES } from "@lervo/context";
import type { KnowledgeQueryHit } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { contextSizedHits } from "../src/index.js";

function hit(path: string, byteCount: number): KnowledgeQueryHit {
  return {
    conceptId: path,
    title: path,
    path,
    ownership: "user",
    assurance: "unreviewed",
    freshness: "current",
    contentHash: `sha256:${"a".repeat(64)}`,
    byteCount,
    score: 1,
    matchedTerms: [],
  };
}

describe("hits context preparation can read", () => {
  it("keeps rank order and leaves out only a document over the source bound", () => {
    const hits = [
      hit("log.md", MAX_CONTEXT_SOURCE_BYTES + 1),
      hit("exact.md", MAX_CONTEXT_SOURCE_BYTES),
      hit("small.md", 10),
    ];
    expect(contextSizedHits(hits).map(({ path }) => path)).toEqual(["exact.md", "small.md"]);
  });
});
