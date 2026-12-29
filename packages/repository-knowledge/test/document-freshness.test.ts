import { describe, expect, it } from "vitest";

import {
  planDocumentFreshnessArchive,
  rewriteDocumentLinks,
} from "../src/document-freshness-archive.js";
import {
  classifyDocumentFreshnessHunk,
  documentFreshnessCrossCheckRequired,
  documentFreshnessRequiredAgreements,
  documentFreshnessDocumentOwnership,
  documentFreshnessInstructionLine,
  documentFreshnessRangeOwnership,
} from "../src/document-freshness-classification.js";
import {
  defaultDocumentFreshnessPolicy,
  type DocumentFreshnessFindingV1,
} from "../src/document-freshness-contract.js";
import {
  documentFreshnessFinding,
  documentFreshnessFindingActionable,
  documentFreshnessFindingsDigest,
} from "../src/document-freshness-finding.js";
import {
  applyDocumentFreshnessHunks,
  documentFreshnessChangedBytes,
  documentFreshnessOutsideBytesUnchanged,
  locateDocumentFreshnessHunks,
} from "../src/document-freshness-hunks.js";
import { lervoManagedRegions } from "../src/document-freshness-managed-regions.js";
import { documentFreshnessPublicationGroup } from "../src/document-freshness-publication-group.js";
import { documentFreshnessPolicySectionValid } from "../src/document-freshness-policy.js";
import {
  admitDocumentFreshnessFindings,
  documentFreshnessPriorityClass,
  orderDocumentFreshnessFindings,
} from "../src/document-freshness-priority.js";
import { documentFreshnessResponseContract } from "../src/document-freshness-response.js";
import {
  documentFreshnessCompactLine,
  documentFreshnessTurnReportSegment,
} from "../src/document-freshness-surfaces.js";
import {
  validateRepositoryKnowledgePolicy,
  defaultRepositoryKnowledgePolicy,
} from "../src/policy.js";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "utf8"));

function finding(overrides: Partial<Parameters<typeof documentFreshnessFinding>[0]> = {}) {
  return documentFreshnessFinding({
    documentPath: "AGENTS.md",
    documentHash: `sha256:${"a".repeat(64)}`,
    currentRevision: "b".repeat(40),
    suspicion: {
      baseRevision: "c".repeat(40),
      raisedAt: "2026-12-01T00:00:00.000Z",
      reasons: [{ reason: "path_changed", target: "path:v2/engine.py", line: 3, via: null }],
    },
    sources: ["document_suspect"],
    connectedPathChanges: [
      {
        path: "v2/engine.py",
        beforeHash: `sha256:${"d".repeat(64)}`,
        afterHash: null,
        disposition: "deleted",
        renamedTo: null,
      },
    ],
    references: [
      {
        line: 3,
        target: "v2/engine.py",
        kind: "path_mention",
        symbol: "Limits",
        resolved: false,
        neverTracked: false,
      },
    ],
    publicationGroup: "entrypoint",
    supersededBy: null,
    detectedAt: "2026-10-05T00:00:00.000Z",
    ...overrides,
  });
}

describe("document freshness finding", () => {
  it("maps suspicion and reference evidence to reasons and a time-free digest", () => {
    const first = finding();
    expect(first.reasons).toEqual(["connected_path_deleted", "reference_target_missing"]);
    const later = finding({ detectedAt: "2026-10-06T00:00:00.000Z" });
    expect(later.findingDigest).toBe(first.findingDigest);
    expect(documentFreshnessFindingsDigest([later])).toBe(documentFreshnessFindingsDigest([first]));
    expect(finding({ documentHash: `sha256:${"e".repeat(64)}` }).findingDigest).not.toBe(
      first.findingDigest,
    );
    // The observed revision is not identity: an unrelated commit keeps attempts, debt, and holds.
    const moved = finding({ currentRevision: "f".repeat(40) });
    expect(moved.currentRevision).toBe("f".repeat(40));
    expect(moved.findingDigest).toBe(first.findingDigest);
  });

  it("maps relation reasons and leaves the informational target_amended without a reason", () => {
    const related = finding({
      suspicion: {
        baseRevision: "c".repeat(40),
        raisedAt: "2026-12-01T00:00:00.000Z",
        reasons: [
          { reason: "target_amended", target: "path:docs/a.md", line: 2, via: "docs/b.md" },
          { reason: "command_removed", target: "command:lervo loop", line: 4, via: null },
          {
            reason: "linked_document_suspect",
            target: "path:docs/c.md",
            line: 5,
            via: "path:docs/d.md",
          },
        ],
      },
      connectedPathChanges: [],
      references: [],
    });
    expect(related.reasons).toEqual(["connected_command_removed", "related_document_changed"]);
    expect(related.verifiedRevision).toBe("c".repeat(40));
    expect(related.suspicions?.map((item) => item.reason)).toEqual([
      "command_removed",
      "linked_document_suspect",
      "target_amended",
    ]);
    const amendedOnly = finding({
      suspicion: {
        baseRevision: null,
        raisedAt: "2026-12-01T00:00:00.000Z",
        reasons: [{ reason: "target_amended", target: "path:docs/a.md", line: 2, via: null }],
      },
      connectedPathChanges: [],
      references: [],
    });
    expect(amendedOnly.reasons).toEqual([]);
    expect(documentFreshnessFindingActionable(amendedOnly)).toBe(false);
  });
});

describe("document freshness priority and admission", () => {
  const content = "# Rules\n\nKeep this.\nHard risk limits live in `v2/engine.py: Limits`.\n";

  it("classifies safety from touched lines before entrypoint, canonical, and other", () => {
    expect(
      documentFreshnessPriorityClass({
        finding: finding(),
        content,
        policy: defaultDocumentFreshnessPolicy,
      }),
    ).toBe("entrypoint");
    expect(
      documentFreshnessPriorityClass({
        finding: finding({
          references: [
            {
              line: 4,
              target: "v2/engine.py",
              kind: "path_mention",
              symbol: null,
              resolved: false,
              neverTracked: false,
            },
          ],
        }),
        content,
        policy: defaultDocumentFreshnessPolicy,
      }),
    ).toBe("safety");
  });

  it("counts the line that states a removed code name as touched", () => {
    const stated = (line: number) =>
      documentFreshnessPriorityClass({
        finding: finding({
          suspicion: null,
          sources: ["code_name_missing"],
          connectedPathChanges: [],
          references: [],
          removedNames: [
            { name: "admitFinding", line, heldIn: "v2/engine.py", writtenIn: "c".repeat(40) },
          ],
        }),
        content,
        policy: defaultDocumentFreshnessPolicy,
      });
    expect([stated(4), stated(3)]).toEqual(["safety", "entrypoint"]);
  });

  it("orders by class and admits within the cycle count and daily token budget", () => {
    const entries = ["d.md", "b.md", "a.md", "c.md"].map((path, index) => ({
      finding: finding({ documentPath: path, detectedAt: `2026-10-0${index + 1}T00:00:00.000Z` }),
      priorityClass: (["other", "safety", "canonical", "safety"] as const)[index]!,
    }));
    const ordered = orderDocumentFreshnessFindings(entries, {
      lastTurn: {},
      continuing: new Set(),
      day: "2026-10-05",
    });
    expect(ordered.map((entry) => entry.finding.documentPath)).toEqual([
      "b.md",
      "c.md",
      "a.md",
      "d.md",
    ]);
    const admission = admitDocumentFreshnessFindings({
      ordered,
      candidates: [],
      holds: [],
      tokensUsedToday: 100_000,
      policy: defaultDocumentFreshnessPolicy,
      now: new Date("2026-10-05T00:00:00.000Z"),
    });
    expect(admission.admitted.map((entry) => entry.finding.documentPath)).toEqual(["b.md"]);
    expect(admission.skippedForBudget).toBe(3);
    expect(admission.skippedForCycleLimit).toBe(0);
    const cycleLimited = admitDocumentFreshnessFindings({
      ordered,
      candidates: [],
      holds: [],
      tokensUsedToday: 0,
      policy: { ...defaultDocumentFreshnessPolicy, maximumCandidatesPerCycle: 2 },
      now: new Date("2026-10-05T00:00:00.000Z"),
    });
    expect(cycleLimited.admitted).toHaveLength(2);
    expect(cycleLimited.skippedForCycleLimit).toBe(2);
  });

  it("never admits held, open, or settled findings", () => {
    const entry = { finding: finding(), priorityClass: "safety" as const };
    const now = new Date("2026-10-05T00:00:00.000Z");
    const base = {
      ordered: [entry],
      tokensUsedToday: 0,
      policy: defaultDocumentFreshnessPolicy,
      now,
    };
    expect(
      admitDocumentFreshnessFindings({
        ...base,
        candidates: [],
        holds: [
          {
            schemaVersion: 1,
            findingDigest: entry.finding.findingDigest,
            documentPath: "AGENTS.md",
            candidateId: "kfresh_000000000000000000000000",
            reason: "reverted",
            until: "2026-10-12T00:00:00.000Z",
          },
        ],
      }).skippedForHold,
    ).toBe(1);
    const candidate = {
      findingDigest: entry.finding.findingDigest,
      documentPath: "AGENTS.md",
      rejection: null,
    };
    expect(
      admitDocumentFreshnessFindings({
        ...base,
        holds: [],
        candidates: [{ ...candidate, state: "verified_pending_cross_check" }],
      }).skippedOpen,
    ).toBe(1);
    expect(
      admitDocumentFreshnessFindings({
        ...base,
        holds: [],
        candidates: [{ ...candidate, state: "applied" }],
      }).skippedSettled,
    ).toBe(1);
    // ADR-0561: exhausted attempts are Lervo debt, held until the backoff and then retried once.
    const rejected = {
      ...candidate,
      state: "rejected" as const,
      rejection: {
        reasonCode: "cross_check_disagreement" as const,
        rejectorKind: "cross_check" as const,
        contestedHunkIds: [],
      },
    };
    const exhausted = { ...base, holds: [], candidates: [rejected, rejected] };
    expect(admitDocumentFreshnessFindings(exhausted).skippedSettled).toBe(1);
    const debt = (retryAt: string) => [{ findingDigest: entry.finding.findingDigest, retryAt }];
    expect(
      admitDocumentFreshnessFindings({ ...exhausted, debt: debt("2026-10-06T00:00:00.000Z") })
        .skippedForHold,
    ).toBe(1);
    expect(
      admitDocumentFreshnessFindings({ ...exhausted, debt: debt("2026-10-04T00:00:00.000Z") })
        .admitted,
    ).toHaveLength(1);
  });
});

describe("document freshness classification and cross-check requirements", () => {
  const source =
    "# Rules\n\nThe guide lives in `ops/old.md`.\n- Use `pnpm check` before commits.\n";
  const range = (text: string) => {
    const start = Buffer.from(source).indexOf(text);
    return { startByte: start, endByte: start + Buffer.byteLength(text) };
  };

  it("derives factual, statement, and safety classes deterministically", () => {
    const guide = range("`ops/old.md`");
    const classify = (replacement: string, evidence: string, path = "docs/guide.md") =>
      classifyDocumentFreshnessHunk({
        documentPath: path,
        source,
        range: guide,
        replacement,
        citedEvidenceText: evidence,
        safetyPatterns: defaultDocumentFreshnessPolicy.safetyPatterns,
      });
    expect(classify("`ops/new.md`", "ops/new.md\n# New")).toBe("factual_reference");
    expect(classify("the new operations handbook", "ops/new.md")).toBe("statement");
    expect(
      classifyDocumentFreshnessHunk({
        documentPath: "AGENTS.md",
        source,
        range: range("`pnpm check`"),
        replacement: "`pnpm verify`",
        citedEvidenceText: "pnpm verify",
        safetyPatterns: [],
      }),
    ).toBe("safety_or_policy");
    expect(documentFreshnessInstructionLine("- Never overwrite user-owned content.")).toBe(true);
    expect(documentFreshnessInstructionLine("Generated routes are listed below.")).toBe(false);
  });

  it("requires two independent agreements for safety, user-owned statements, and archives", () => {
    const agreements = (
      ownership: "lervo_managed" | "user_owned",
      changeClass: "factual_reference" | "statement" | "safety_or_policy" | null,
      operation: "edit" | "archive" = "edit",
    ) => documentFreshnessRequiredAgreements({ ownership, changeClass, operation });
    expect(agreements("lervo_managed", "statement")).toBe(1);
    expect(agreements("user_owned", "factual_reference")).toBe(1);
    expect(agreements("user_owned", "statement")).toBe(2);
    expect(agreements("lervo_managed", "safety_or_policy")).toBe(2);
    expect(agreements("user_owned", null, "archive")).toBe(2);
    const policy = defaultDocumentFreshnessPolicy;
    expect(
      documentFreshnessCrossCheckRequired({
        ownership: "lervo_managed",
        changeClass: "factual_reference",
        operation: "edit",
        policy,
      }),
    ).toBe(false);
    expect(
      documentFreshnessCrossCheckRequired({
        ownership: "lervo_managed",
        changeClass: "statement",
        operation: "edit",
        policy,
      }),
    ).toBe(true);
    expect(
      documentFreshnessCrossCheckRequired({
        ownership: "user_owned",
        changeClass: "factual_reference",
        operation: "edit",
        policy: { crossCheck: "never" },
      }),
    ).toBe(true);
  });

  it("resolves managed-block ranges and document ownership", () => {
    const managed =
      "# A\n\n<!-- lervo:begin block=routes schema=1 -->\nRoutes are in `a.md`.\n<!-- lervo:end block=routes -->\n\nUser `b.md`.\n";
    const at = (text: string) => {
      const start = Buffer.from(managed).indexOf(text);
      return { startByte: start, endByte: start + Buffer.byteLength(text) };
    };
    expect(
      documentFreshnessRangeOwnership({
        bytes: bytes(managed),
        documentOwnership: "user_owned",
        range: at("`a.md`"),
      }),
    ).toEqual({
      ownership: "lervo_managed",
      managedBlockId: "routes",
    });
    expect(
      documentFreshnessRangeOwnership({
        bytes: bytes(managed),
        documentOwnership: "user_owned",
        range: at("`b.md`"),
      }),
    ).toEqual({
      ownership: "user_owned",
      managedBlockId: null,
    });
    expect(
      documentFreshnessRangeOwnership({
        bytes: bytes(managed),
        documentOwnership: "user_owned",
        range: at("routes schema=1 -->\nRoutes"),
      }),
    ).toBeNull();
    const generated =
      "# A\n\n<!-- lervo:begin block=routes schema=2 -->\nRoutes `a.md`.\n<!-- lervo:end block=routes -->\n\nUser `b.md`.\n";
    const generatedAt = (text: string) => {
      const start = Buffer.from(generated).indexOf(text);
      return { startByte: start, endByte: start + Buffer.byteLength(text) };
    };
    expect(lervoManagedRegions(bytes(generated))).toMatchObject([{ blockId: "routes", schema: 2 }]);
    expect(
      documentFreshnessRangeOwnership({
        bytes: bytes(generated),
        documentOwnership: "user_owned",
        range: generatedAt("`a.md`"),
      }),
    ).toBeNull();
    expect(
      documentFreshnessRangeOwnership({
        bytes: bytes(generated),
        documentOwnership: "user_owned",
        range: generatedAt("`b.md`"),
      }),
    ).toEqual({ ownership: "user_owned", managedBlockId: null });
    expect(
      documentFreshnessDocumentOwnership({
        documentPath: "docs/knowledge/a.md",
        publicationRoot: "docs/knowledge",
        roles: [],
      }),
    ).toBe("lervo_managed");
    expect(
      documentFreshnessDocumentOwnership({
        documentPath: "README.md",
        publicationRoot: "docs/knowledge",
        roles: [{ path: "README.md", lifecycleOwner: "user", rewritePolicy: "repository_tool" }],
      }),
    ).toBe("user_owned");
  });
});

describe("document freshness hunks", () => {
  it("locates exact unique text, applies from the end, and measures minimal changed bytes", () => {
    const source = bytes("alpha beta gamma\nalpha delta\n");
    expect(locateDocumentFreshnessHunks(source, ["alpha"])).toMatchObject({
      status: "invalid",
      reason: "ambiguous",
    });
    expect(locateDocumentFreshnessHunks(source, ["omega"])).toMatchObject({
      status: "invalid",
      reason: "not_found",
    });
    expect(locateDocumentFreshnessHunks(source, ["beta gamma", "gamma\nalpha"])).toMatchObject({
      reason: "overlapping",
    });
    const location = locateDocumentFreshnessHunks(source, ["beta", "delta"]);
    if (location.status !== "located") throw new Error("expected located hunks");
    const hunks = [
      { range: location.ranges[0]!, replacement: "BETA" },
      { range: location.ranges[1]!, replacement: "epsilon" },
    ];
    const output = applyDocumentFreshnessHunks(source, hunks);
    expect(Buffer.from(output).toString("utf8")).toBe("alpha BETA gamma\nalpha epsilon\n");
    expect(documentFreshnessOutsideBytesUnchanged(source, output, hunks)).toBe(true);
    expect(documentFreshnessOutsideBytesUnchanged(source, bytes("changed"), hunks)).toBe(false);
    expect(documentFreshnessChangedBytes(source, hunks)).toBe(4 + 7);
  });
});

describe("document freshness provider response", () => {
  const hash = (seed: string) => `sha256:${seed.repeat(64)}`;
  // The same path at two revisions is two evidence items.
  const evidence = [
    { path: "x.md", hash: hash("a") },
    { path: "x.md", hash: hash("b") },
    { path: "y.md", hash: hash("c") },
  ];
  const contract = documentFreshnessResponseContract(evidence);
  const proposal = (citations: unknown[]) => ({
    operation: "edit",
    hunks: [{ before: "a", after: "b", claims: [{ text: "Moved.", evidence: citations }] }],
    archiveName: null,
    currentDocumentPath: null,
    explanation: "",
  });

  it("gives the provider evidence references, never hashes, to cite (ADR-0604)", () => {
    expect(contract.view).toEqual([
      { evidence: "e1", path: "x.md" },
      { evidence: "e2", path: "x.md" },
      { evidence: "e3", path: "y.md" },
    ]);
    const native = contract.schema as unknown as {
      properties: {
        hunks: {
          items: {
            properties: { claims: { items: { properties: { evidence: { items: unknown } } } } };
          };
        };
      };
    };
    expect(native.properties.hunks.items.properties.claims.items.properties.evidence.items).toEqual(
      {
        type: "object",
        additionalProperties: false,
        properties: {
          evidence: { enum: ["e1", "e2", "e3"] },
          path: { enum: ["x.md", "y.md"], "x-lervo-ref-kind": "path" },
        },
        required: ["evidence", "path"],
      },
    );
    // Nothing in the contract asks for a hash any more.
    expect(JSON.stringify(contract.schema)).not.toMatch(/hash|minLength":71/u);
  });

  it("maps cited references to exact hashes and accepts only the response contract", () => {
    const valid = proposal([{ evidence: "e2", path: "x.md" }]);
    expect(contract.parse(valid)?.hunks[0]?.claims[0]?.evidence).toEqual([
      { path: "x.md", hash: hash("b") },
    ]);
    expect(contract.parse({ ...valid, hunks: [] })).toBeNull();
    expect(contract.parse({ ...valid, operation: "rewrite" })).toBeNull();
    for (const citation of [
      // A hash copied back, a garbled reference, and a reference whose path names another item.
      { path: "x.md", hash: hash("a") },
      { evidence: "e4", path: "x.md" },
      { evidence: "e3", path: "x.md" },
    ])
      expect(contract.parse(proposal([citation]))).toBeNull();
    expect(contract.parse({ ...valid, operation: "no_change_needed", hunks: [] })?.operation).toBe(
      "no_change_needed",
    );
  });

  it("allows no hunk when the bundle has no evidence, without an empty enum", () => {
    const empty = documentFreshnessResponseContract([]);
    expect(JSON.stringify(empty.schema)).not.toContain('"enum":[]');
    expect(empty.schema).toMatchObject({ properties: { hunks: { maxItems: 0 } } });
    expect(empty.parse(proposal([{ evidence: "e1", path: "x.md" }]))).toBeNull();
    expect(
      empty.parse({ ...proposal([]), operation: "needs_owner_input", hunks: [] })?.operation,
    ).toBe("needs_owner_input");
  });
});

describe("document freshness archive", () => {
  it("rebases outgoing links and rewrites inbound links outside fenced code", () => {
    const rewritten = rewriteDocumentLinks({
      documentPath: "docs/a.md",
      content: "[x](b.md#part)\n```\n[y](b.md)\n```\n[ref]: ./b.md\n[web](https://example.com)\n",
      rewrite: (target) => (target === "docs/b.md" ? "../c.md" : null),
    });
    expect(rewritten.content).toBe(
      "[x](../c.md#part)\n```\n[y](b.md)\n```\n[ref]: ../c.md\n[web](https://example.com)\n",
    );
    expect(rewritten.rewrites).toHaveLength(2);
    const plan = planDocumentFreshnessArchive({
      documentPath: "FINAL.md",
      content: "# Final\n\n[spec](docs/spec.md)\n",
      historicalRoot: "docs/archive",
      suggestedName: "v1-final.md",
      currentDocumentPath: "docs/spec.md",
      archivedOn: "2026-10-05",
      ownership: "user_owned",
      inboundDocuments: [{ path: "docs/notes/n.md", content: "[f](../../FINAL.md)\n" }],
    });
    expect(plan.targetPath).toBe("docs/archive/v1-final.md");
    expect(plan.banner).toBe(
      "> Historical: archived on 2026-10-05. The current document is [docs/spec.md](../spec.md).\n\n",
    );
    expect(plan.outgoingLinkRewrites[0]).toMatchObject({ from: "docs/spec.md", to: "../spec.md" });
    expect(plan.inboundLinkRewrites[0]).toMatchObject({
      path: "docs/notes/n.md",
      to: "../archive/v1-final.md",
    });
  });
});

describe("document freshness surfaces", () => {
  const summary = {
    staleCount: 2,
    safetyCount: 1,
    firstSafetyPath: "AGENTS.md",
    awaitingReviewCount: 1,
    appliedRecentPaths: ["README.md"],
    blocked: false,
  };

  it("renders a bounded compact line and turn-report segment only when counts are non-zero", () => {
    const line = documentFreshnessCompactLine(summary)!;
    expect(line).toBe(
      "Document freshness (no owner action): 2 stale (1 safety: AGENTS.md), 1 candidate held by Lervo, 1 refreshed; lervo knowledge freshness status",
    );
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(200);
    expect(
      Buffer.byteLength(
        documentFreshnessCompactLine({ ...summary, firstSafetyPath: "x".repeat(400) })!,
      ),
    ).toBeLessThanOrEqual(200);
    expect(
      documentFreshnessCompactLine({
        ...summary,
        staleCount: 0,
        safetyCount: 0,
        awaitingReviewCount: 0,
        appliedRecentPaths: [],
      }),
    ).toBeNull();
    expect(documentFreshnessTurnReportSegment(summary)).toBe(
      "docs: 1 refreshed (README.md), 1 held by Lervo",
    );
  });
});

describe("document freshness publication group", () => {
  it("classifies historical, generated, entrypoint, canonical, and other documents", () => {
    const group = (path: string, content = "# Title\n") =>
      documentFreshnessPublicationGroup({
        path,
        content,
        publicationRoot: "docs/knowledge",
        archiveScopes: ["docs/archive"],
        rolePaths: new Set(["docs/guide/product.md"]),
      });
    expect(group("docs/archive/v1.md")).toBe("historical");
    expect(group("docs/design.md", "> Historical: replaced by v4.\n")).toBe("historical");
    expect(group("docs/knowledge/index.md")).toBe("generated");
    expect(group("AGENTS.md")).toBe("entrypoint");
    expect(group("packages/core/README.md")).toBe("entrypoint");
    expect(group("docs/README.md")).toBe("other");
    expect(group("docs/specifications/a.md")).toBe("canonical");
    expect(group("docs/guide/product.md")).toBe("canonical");
  });
});

describe("document freshness policy", () => {
  it("validates the optional policy section and keeps defaults for absent keys", () => {
    expect(documentFreshnessPolicySectionValid(undefined)).toBe(true);
    expect(
      documentFreshnessPolicySectionValid({ maximumTokensPerDay: 150_000, crossCheck: "always" }),
    ).toBe(true);
    expect(documentFreshnessPolicySectionValid({ maximumEditRatio: 2 })).toBe(false);
    expect(documentFreshnessPolicySectionValid({ unknown: true })).toBe(false);
    expect(documentFreshnessPolicySectionValid({ historicalRoot: "../outside" })).toBe(false);
    expect(() =>
      validateRepositoryKnowledgePolicy({
        ...defaultRepositoryKnowledgePolicy,
        documentFreshness: { holdDays: 0 },
      }),
    ).toThrow();
    expect(
      validateRepositoryKnowledgePolicy({
        ...defaultRepositoryKnowledgePolicy,
        documentFreshness: { holdDays: 3 },
      }).documentFreshness,
    ).toEqual({ holdDays: 3 });
  });
});

export type { DocumentFreshnessFindingV1 };

describe("unresolved references in freshness generation", () => {
  it("tells the generator that no_change_needed cannot settle an unresolved reference", async () => {
    const { documentFreshnessGenerationInstruction } =
      await import("../src/document-freshness-response.js");
    expect(documentFreshnessGenerationInstruction).toContain(
      "When untrustedSourceData.unresolvedReferences is not empty, no_change_needed is never accepted",
    );
    expect(documentFreshnessGenerationInstruction).toContain(
      "append ` (removed)` to that same line",
    );
  });

  it("accepts a removed target that its own line marks as removed", async () => {
    const { unresolvedDocumentReferences } =
      await import("../src/document-freshness-references.js");
    const oracle = {
      exists: (path: string) => path === "docs/current.md",
      readText: () => null,
      topLevel: (segment: string) => ["docs", "packages"].includes(segment),
    };
    const before = "# Evidence\n\nThe check read `packages/runtime/test/._worker.test.ts`.\n";
    const after =
      "# Evidence\n\nThe check read `packages/runtime/test/._worker.test.ts` (removed).\n";
    expect(
      unresolvedDocumentReferences({ path: "docs/evidence/a.md", content: before, oracle }),
    ).toHaveLength(1);
    expect(
      unresolvedDocumentReferences({ path: "docs/evidence/a.md", content: after, oracle }),
    ).toEqual([]);
  });
});
