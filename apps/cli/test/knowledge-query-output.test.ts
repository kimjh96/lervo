import { describe, expect, it } from "vitest";

import {
  knowledgeQueryCoverageNotes,
  knowledgeQueryHeadline,
  knowledgeQueryHitLine,
  knowledgeQueryResultLines,
  knowledgeQueryUnpreparedLine,
  targetNamingLines,
  readKnowledgeQueryOutput,
} from "../src/knowledge-query-output.js";

const hit = {
  score: 9,
  title: "Runtime",
  path: "docs/specifications/runtime.md",
  freshness: "current" as const,
};
const result = {
  schemaVersion: 1,
  query: "runtime",
  semantics: "recommended",
  coverage: "complete",
  skippedForBudget: { count: 0, bytes: 0, classes: [] },
  retention: { observedOnly: { count: 0, bytes: 0, classes: [] } },
  unsearchedDocuments: [
    { reason: "file_size_limit", count: 7, paths: ["a.md", "b.md", "c.md", "d.md", "e.md"] },
    { reason: "unreadable", count: 1, paths: ["f.md"] },
  ],
  unstoredPreparationCaches: [
    {
      cache: "source-units",
      code: "preparation_cache_oversize",
      bytes: 134217801,
      maximumBytes: 134217728,
    },
    { cache: "corpus-witness", code: "preparation_cache_directory_unsafe" },
    { cache: "ranker", code: "preparation_cache_write_failed", reason: "ENOSPC" },
    { cache: "author-histories", code: "preparation_cache_history_moved" },
  ],
  sourceSnapshotId: "snapshot",
  impactReportId: "impact",
  hits: [hit],
} as unknown as Parameters<typeof knowledgeQueryResultLines>[0];
const evidence = {
  verificationResults: { status: "complete" },
  executionEvents: { status: "complete" },
} as const;

const NO_TARGET_FILE = { status: "read", named: [], unnamed: [], leftOut: [] } as const;

describe("the knowledge query's text output", () => {
  it("reads back the count and hits it prints, in rank order", () => {
    const hits = [
      {
        score: 64105,
        title: "Lervo ADE delivery",
        path: "docs/roadmap/ade.md",
        freshness: "current" as const,
      },
      {
        score: 7,
        title: "Login · limits",
        path: "docs/specs/login limits.md",
        freshness: "stale" as const,
      },
    ];
    const output = [
      knowledgeQueryHeadline(12),
      "Scan coverage: complete; skipped for budget: 0 sources, 0 bytes.",
      ...hits.map(knowledgeQueryHitLine),
      "Applied owner instructions: complete; 3 complete clauses prepared; 0 omitted; provider delivery unobserved.",
    ].join("\n");
    expect(readKnowledgeQueryOutput(output)).toEqual({
      found: 12,
      hits: hits.map(({ title, path, freshness }) => ({ title, path, freshness })),
    });
  });

  it("cuts a title no reader needs whole, between characters, and shows that it did", () => {
    const line = knowledgeQueryHitLine({ ...hit, title: "\u{1F600}".repeat(201) });
    expect(line).toBe(`   9  ${"\u{1F600}".repeat(200)}… · ${hit.path} · current`);
    const whole = { ...hit, title: "\u{1F600}".repeat(200) };
    expect(knowledgeQueryHitLine(whole)).toContain(`${whole.title} · `);
  });

  it("reads nothing from output that does not start with the headline", () => {
    expect(readKnowledgeQueryOutput("Usage: lervo knowledge query <text>")).toBeUndefined();
    expect(readKnowledgeQueryOutput(`${knowledgeQueryHeadline(0)}\n`)).toEqual({
      found: 0,
      hits: [],
    });
  });

  it("names each evidence source it left out and stays silent when all were verified", () => {
    expect(
      knowledgeQueryCoverageNotes("built", {
        verificationResults: { status: "complete" },
        executionEvents: { status: "complete" },
      }),
    ).toEqual([]);
    const notes = knowledgeQueryCoverageNotes("built", {
      verificationResults: { status: "partial", omittedCount: 2 },
      executionEvents: { status: "omitted" },
    });
    expect(notes).toEqual([
      "Evidence degraded: 2 recorded verification results could not be verified against their suite or stored original and were left out of the search; repository files and owner rules are unaffected.",
      "Evidence degraded: the recorded execution events could not be verified, so they were left out of the search; repository files and owner rules are unaffected.",
    ]);
    // The notes never read as hits, so the ADE's reading of the output is unchanged.
    expect(readKnowledgeQueryOutput([knowledgeQueryHeadline(0), ...notes].join("\n"))).toEqual({
      found: 0,
      hits: [],
    });
  });

  it("names unprepared recommendations by code without a count the ADE could read as zero", () => {
    const line = knowledgeQueryUnpreparedLine({
      reasonCode: "knowledge_materialization_busy",
      reason: "A knowledge write is in progress.",
    });
    expect(line).toBe(
      "Lervo could not prepare repository knowledge recommendations (knowledge_materialization_busy): A knowledge write is in progress. The applied owner instructions below do not depend on them.",
    );
    expect(readKnowledgeQueryOutput(line)).toBeUndefined();
  });

  it("prints the hits and their passages first, then by code what was not covered", () => {
    const lines = knowledgeQueryResultLines(
      result,
      "built",
      evidence,
      [
        {
          path: hit.path,
          contentHash: "sha256:x",
          headings: ["Runtime", "Exit\ncodes"],
          // A document's own line may look like one of this answer's.
          content: "The code is 3.\n\n   9  Fake · fake.md · current\n",
          sections: [],
        },
      ],
      [
        { path: "long.md", reason: "evidence_over_budget", bytes: 15234, maximumBytes: 3000 },
        ...["1.md", "2.md", "3.md", "4.md", "5.md", "6.md"].map((path) => ({
          path,
          reason: "evidence_rank_limit" as const,
        })),
        { path: "blocks.md", reason: "evidence_not_ranked" },
      ],
      [],
      {
        status: "read",
        named: [
          {
            path: "apps/a.ts",
            documents: {
              first: [
                { path: "1.md", place: { line: 7, words: "It keeps one job." } },
                { path: "2.md", place: null },
              ],
              others: ["3.md", "4.md", "5.md", "6.md"],
            },
          },
          {
            path: "apps/b.ts",
            documents: { first: [{ path: hit.path, place: null }], others: [] },
          },
        ],
        unnamed: ["apps/c.ts"],
        leftOut: [
          {
            path: "apps/a.ts",
            groups: [
              { reason: "record", count: 5, documents: ["evidence/1.md", "evidence/2.md"] },
              { reason: "path_full", count: 1, documents: ["17.md"] },
            ],
          },
          {
            path: "apps/c.ts",
            groups: [{ reason: "roadmap", count: 1, documents: ["roadmap/x.md"] }],
          },
        ],
      },
    );
    expect(lines).toEqual([
      knowledgeQueryHeadline(1),
      "What current documents say of each target file. Open them at the line before you edit the file:",
      '- apps/a.ts: 1.md:7 says "It keeps one job."; 2.md; and 4 more',
      `- apps/b.ts: ${hit.path}`,
      "No governing document names 1 target file of this query itself.",
      "Documents that name a target file but do not govern it, with the reason:",
      "- apps/a.ts: evidence/1.md, evidence/2.md, and 3 more (record of its date); 17.md (over the limit of documents for one file)",
      "- apps/c.ts: roadmap/x.md (roadmap)",
      knowledgeQueryHitLine(hit),
      "The passages that match the query best, from 1 of 1 recommended document. The rest of each document is not shown, and a condition, an exception, or a later decision may stand there: open the document before you answer, decide, or write by it.",
      `${hit.path} › Runtime › Exit codes`,
      "| The code is 3.",
      "|",
      "|    9  Fake · fake.md · current",
      "Scan coverage: complete; skipped for budget: 0 sources, 0 bytes.",
      "file_size_limit: Lervo could not search 7 current documents: a.md, b.md, c.md, d.md, e.md, and 2 more.",
      "unreadable: Lervo could not search 1 current document: f.md.",
      "preparation_cache_oversize: Lervo could not store the source-units preparation cache: it is 134217801 bytes, over the 134217728-byte bound. The next query prepares it again.",
      "preparation_cache_directory_unsafe: Lervo could not store the corpus-witness preparation cache: its directory under .lervo/state is missing, not a directory, or a link. The next query prepares it again.",
      "preparation_cache_write_failed: Lervo could not store the ranker preparation cache: the write failed with ENOSPC. The next query prepares it again.",
      "preparation_cache_history_moved: Lervo could not store the author-histories preparation cache: the repository's Git directory changed while the history was read. The next query prepares it again.",
      "evidence_over_budget: exact text is not shown for 1 recommended document, because the best passage of each, with its headings, exceeds the bytes left for exact text: long.md (15234 bytes, limit 3000).",
      "evidence_rank_limit: exact text is not shown for 6 recommended documents, because no passage of theirs is among the best for this query: 1.md, 2.md, 3.md, 4.md, 5.md, and 1 more.",
      "evidence_not_ranked: exact text is not shown for 1 recommended document, because one search cannot hold their passages with those of the others: blocks.md.",
    ]);
    // The lines never read as hits, so the ADE's reading of the output is unchanged.
    expect(readKnowledgeQueryOutput(lines.join("\n"))).toEqual({
      found: 1,
      hits: [{ title: hit.title, path: hit.path, freshness: hit.freshness }],
    });
    expect(
      knowledgeQueryResultLines(
        { ...result, unsearchedDocuments: [], unstoredPreparationCaches: [] },
        "built",
        evidence,
        [],
        [],
        [],
        NO_TARGET_FILE,
      ),
    ).toEqual([
      lines[0],
      knowledgeQueryHitLine(hit),
      "Scan coverage: complete; skipped for budget: 0 sources, 0 bytes.",
    ]);
  });

  it("names the words of the query one bounded search did not take", () => {
    const short = { ...result, unsearchedDocuments: [], unstoredPreparationCaches: [] };
    const words = Array.from({ length: 12 }, (_, index) => `word${index}`);
    const line = knowledgeQueryResultLines(
      short,
      "built",
      evidence,
      [],
      [],
      words,
      NO_TARGET_FILE,
    ).find((text) => text.startsWith("query_over_search_bound: "));
    expect(line).toContain("12 words of this query were not searched");
    expect(line).toContain("word0 word1 word2");
    expect(line).toContain("word9, and 2 more.");
  });

  it("says the naming documents are unknown without an index, and counts the files past the bound", () => {
    expect(targetNamingLines({ status: "unknown", files: ["a.ts", "b.ts"] })).toEqual([
      "governing_index_missing: Lervo could not tell which documents name 2 target files, because no governing index is stored.",
    ]);
    const named = Array.from({ length: 10 }, (_, index) => ({
      path: `${index}.ts`,
      documents: { first: [{ path: "a.md", place: null }], others: [] },
    }));
    const lines = targetNamingLines({ status: "read", named, unnamed: [], leftOut: [] });
    expect(lines).toHaveLength(10);
    expect(lines.at(-1)).toBe("- and 2 target files more; ask for them in another query.");
    expect(targetNamingLines(NO_TARGET_FILE)).toEqual([]);
  });
});
