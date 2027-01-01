import {
  canonicalJson,
  defaultDocumentFreshnessPolicy,
  DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
  sha256,
  type PrioritizedDocumentFreshnessFinding,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import type { FreshnessEvidenceBundleV1 } from "../src/freshness-evidence-bundle.js";
import { freshnessRecoveryKey } from "../src/freshness-finding-work.js";
import { freshnessGenerationRequestBytes } from "../src/freshness-generation.js";
import { freshnessRequestPages } from "../src/freshness-request-pages.js";

const hashOf = (value: string) => sha256(value);

/** A small document with one changed path whose diff is `diff`. */
function bundleOf(diff: string): FreshnessEvidenceBundleV1 {
  return {
    schemaVersion: 1,
    kind: "document_freshness.evidence_bundle",
    document: {
      path: "docs/specs/small.md",
      hash: hashOf("doc"),
      text: "# Small\n\nIt names a.\n",
    },
    reasons: [],
    suspicions: [],
    unresolvedReferences: [],
    changedPaths: [
      {
        path: "src/a.ts",
        beforeHash: hashOf("a"),
        afterHash: hashOf("a!"),
        disposition: "modified",
        renamedTo: null,
        diff,
        excerpts: [],
      },
    ],
    deletedPaths: [],
    relatedDocuments: [],
    evidence: [{ path: "src/a.ts", hash: hashOf("a") }],
    evidenceTruncated: false,
    directories: [],
    coverage: { status: "ready", selectedCount: 1, omittedCount: 0, nextCursor: null },
    writingContract: { writingPolicyId: "writing_en-human", contractHash: hashOf("contract") },
    instructions: "",
  };
}

describe("freshness pages of diff pieces", () => {
  it("keeps every page of ten or more pieces within the bound, with the widest part number", () => {
    const rows = Array.from({ length: 600 }, (_, index) => `+v${index % 7}`);
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1111111..2222222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      `@@ -0,0 +1,${rows.length} @@`,
      ...rows,
      "",
    ].join("\n");
    const bundle = bundleOf(diff);
    const fixed = freshnessGenerationRequestBytes(bundleOf(""));
    const whole = freshnessGenerationRequestBytes(bundle);
    let checked = 0;
    const over: string[] = [];
    // Every bound, byte by byte, where the diff is cut into ten pieces or more: a piece measured with
    // a one-digit part number is a byte over once the page names part 10.
    for (let bound = fixed + 40; bound < fixed + Math.floor((whole - fixed) / 9); bound += 1) {
      const pages = freshnessRequestPages(bundle, bound);
      if (pages === null || pages.length < 10) continue;
      checked += 1;
      for (const page of pages) {
        const bytes = freshnessGenerationRequestBytes(page);
        if (bytes > bound)
          over.push(
            `bound ${bound}: part ${JSON.stringify(page.changedPaths[0]?.diffPart)} ${bytes}`,
          );
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(over.slice(0, 3)).toEqual([]);
  }, 60_000);
});

describe("freshness recovery key", () => {
  it("admits once more a finding whose recovery was exhausted before diff pieces or pages across days", () => {
    const entry = {
      finding: {
        documentPath: "docs/specs/small.md",
        documentHash: hashOf("doc"),
        connectedPathChanges: [],
        references: [],
      },
      priorityClass: "normal",
    } as unknown as PrioritizedDocumentFreshnessFinding;
    const policy = defaultDocumentFreshnessPolicy;
    /** The key as a build before each paging decision wrote it, from its contract constants. */
    const keyBefore = (...paging: string[]) =>
      sha256(
        canonicalJson([
          entry.finding.documentPath,
          entry.finding.documentHash,
          entry.finding.connectedPathChanges,
          entry.finding.references,
          policy,
          DOCUMENT_FRESHNESS_EVIDENCE_CONTRACT,
          ...paging,
        ]),
      );
    const key = freshnessRecoveryKey(entry, policy);
    // ADR-0754, ADR-0780, ADR-0790, ADR-0791, ADR-1070, ADR-1119, ADR-1134, and
    // ADR-1218 each change the key, so a recovery recorded under
    // an earlier one is not found, and the finding is asked again.
    const decisions = [
      "lervo.document-freshness.request-pages.v1",
      "lervo.document-freshness.document-pages.v1",
      "lervo.document-freshness.diff-pieces.v1",
      "lervo.document-freshness.pages-across-days.v1",
      "lervo.document-freshness.evidence-gaps.v1",
      "lervo.document-freshness.whole-diffs.v1",
      "lervo.document-freshness.listed-folders.v1",
      "lervo.document-freshness.listed-files.v1",
    ];
    for (let count = 0; count < decisions.length; count += 1)
      expect(key).not.toBe(keyBefore(...decisions.slice(0, count)));
    expect(key).toBe(keyBefore(...decisions));
  });
});
