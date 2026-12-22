import { MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS } from "@lervo/schemas";
import { evaluateDocumentLayout } from "@lervo/documents";
import {
  defaultRepositoryDocumentPolicy,
  type RepositoryDocumentCapacityPolicy,
} from "@lervo/project";
import { describe, expect, it } from "vitest";

import { generatedInstructionFolderLimit, withGeneratedInstructionCapacity } from "../src/index.js";

const folder = "docs/instructions/generated";
const rule = (index: number) => `${folder}/rule_${String(index).padStart(24, "0")}.md`;
const base = defaultRepositoryDocumentPolicy.capacity;

/**
 * The layout verdict for writing one rule past a folder already at its bound under `policy`. The
 * repository's own total is widened so only the folder's bound can refuse.
 */
function pastBound(policy: RepositoryDocumentCapacityPolicy) {
  return evaluateDocumentLayout({
    snapshot: Array.from({ length: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS }, (_, index) => ({
      path: rule(index),
      contentHash: `sha256:${String(index).padStart(64, "0")}`,
      ownership: "lervo_generated" as const,
    })),
    operations: [
      {
        operationId: "rule-past-bound",
        action: "create",
        path: rule(MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS),
        contentHash: `sha256:${"f".repeat(64)}`,
      },
    ],
    policy: withGeneratedInstructionCapacity({
      ...policy,
      maxRepositoryDocuments: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS * 2,
    }),
    roles: [],
  });
}

const refusal = expect.objectContaining({
  code: "document_directory_file_capacity_exceeded",
  directory: folder,
  projected: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS + 1,
  limit: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS,
});

describe("owner-rule folder capacity (ADR-0684)", () => {
  it("refuses the rule past the bound even when the repository default allows more", () => {
    const evaluation = pastBound({
      ...base,
      maxDirectDocuments: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS + 100,
    });
    expect(evaluation.blockers).toEqual([refusal]);
  });

  it("refuses the rule past the bound even when the repository widens the folder itself", () => {
    const evaluation = pastBound({
      ...base,
      overrides: [
        {
          scopePath: folder,
          role: "generated_reference",
          maxDirectDocuments: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS + 100,
          maxDocumentBearingChildDirectories: 32,
        },
      ],
    });
    expect(evaluation.blockers).toEqual([refusal]);
  });

  it("keeps a repository override that narrows the folder", () => {
    const narrowed = withGeneratedInstructionCapacity({
      ...base,
      overrides: [
        {
          scopePath: folder,
          role: "generated_reference",
          maxDirectDocuments: 40,
          maxDocumentBearingChildDirectories: 8,
        },
      ],
    });
    expect(narrowed.overrides).toEqual([
      {
        scopePath: folder,
        role: "generated_reference",
        maxDirectDocuments: 40,
        maxDocumentBearingChildDirectories: 8,
      },
    ]);
    expect(generatedInstructionFolderLimit(narrowed)).toBe(40);
    expect(generatedInstructionFolderLimit(base)).toBe(MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS);
  });
});
