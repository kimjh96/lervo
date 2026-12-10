import { MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS } from "@lervo/schemas";
import { evaluateDocumentLayout } from "@lervo/documents";
import {
  defaultRepositoryDocumentPolicy,
  type RepositoryDocumentCapacityPolicy,
} from "@lervo/project";
import { describe, expect, it } from "vitest";

import { withGeneratedInstructionCapacity } from "../src/index.js";

const folder = "docs/instructions/generated";
const rule = (index: number) => `${folder}/rule_${String(index).padStart(24, "0")}.md`;
const base = defaultRepositoryDocumentPolicy.capacity;

/** The layout verdict for writing rule 65 beside 64 stored rules under `policy`. */
function sixtyFifth(policy: RepositoryDocumentCapacityPolicy) {
  return evaluateDocumentLayout({
    snapshot: Array.from({ length: MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS }, (_, index) => ({
      path: rule(index),
      contentHash: `sha256:${String(index).padStart(64, "0")}`,
      ownership: "lervo_generated" as const,
    })),
    operations: [
      {
        operationId: "rule-65",
        action: "create",
        path: rule(MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS),
        contentHash: `sha256:${"f".repeat(64)}`,
      },
    ],
    policy: withGeneratedInstructionCapacity(policy),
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
  it("refuses rule 65 even when the repository default allows more", () => {
    const evaluation = sixtyFifth({ ...base, maxDirectDocuments: 100 });
    expect(evaluation.blockers).toEqual([refusal]);
  });

  it("refuses rule 65 even when the repository widens the folder itself", () => {
    const evaluation = sixtyFifth({
      ...base,
      overrides: [
        {
          scopePath: folder,
          role: "generated_reference",
          maxDirectDocuments: 100,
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
  });
});
