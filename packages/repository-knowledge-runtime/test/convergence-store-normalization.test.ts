// Normalization apply under the store's authority (ADR-0687): the reviewed plan is planned against
// the store's records and stored as proposals; nothing is applied to the repository.
import {
  applyDocumentNormalizationPlan,
  createDocumentNormalizationPlan,
  inspectConfiguredDocumentNormalization,
} from "@lervo/repository-knowledge";
import { beforeEach, expect, it, vi } from "vitest";

import type { ConvergenceKnowledgeStore } from "../src/convergence-store-results.js";
import { applyNormalizationBatch } from "../src/normalization-apply-stage.js";

const candidateId = "knorm_1f9ec48430c45c03b588263a";
const record = { path: ".lervo/knowledge/document-normalizations/aa/r.yaml", content: "r\n" };

vi.mock("@lervo/repository-knowledge", async (load) => ({
  ...(await load<typeof import("@lervo/repository-knowledge")>()),
  loadDocumentNormalizationCandidate: vi.fn(async () => ({
    candidateId: "knorm_1f9ec48430c45c03b588263a",
    items: [
      {
        operationId: "op_a",
        sourcePath: "docs/a.md",
        sourceContentHash: "sha256:a",
        approvalHash: "sha256:approval",
        outputs: [{ path: "docs/a.md" }],
      },
    ],
  })),
  createDocumentNormalizationPlan: vi.fn(),
  applyDocumentNormalizationPlan: vi.fn(),
  inspectConfiguredDocumentNormalization: vi.fn(),
}));
vi.mock("../src/stage-receipt.js", () => ({
  completeConvergenceStage: vi.fn(async (input: unknown) => input),
  waitingConvergenceStage: vi.fn(async (input: object) => ({ ...input, waiting: true })),
}));
vi.mock("../src/source-observation.js", () => ({
  convergenceSourceObservation: vi.fn(() => ({})),
}));
vi.mock("../src/workforce.js", () => ({
  withConvergenceAssignment: vi.fn(async (input: { run(authority: unknown): unknown }) =>
    input.run({
      agent: { agentId: "agt_writer" },
      delegation: { normalizationRoots: ["docs"] },
      assertCurrent: async () => undefined,
    }),
  ),
}));

const plan = {
  planId: "knormplan_1",
  status: "review_required",
  operations: [{ path: "docs/a.md", action: "update", content: "# A\n" }],
};

beforeEach(() => {
  vi.mocked(createDocumentNormalizationPlan)
    .mockReset()
    .mockResolvedValue(plan as never);
  vi.mocked(applyDocumentNormalizationPlan).mockReset();
  vi.mocked(inspectConfiguredDocumentNormalization)
    .mockReset()
    .mockResolvedValue({ pendingDocuments: [] } as never);
});

function knowledgeStore() {
  const stored: unknown[] = [];
  const store: ConvergenceKnowledgeStore = {
    version: async () => 0,
    normalizationRecords: async () => [record],
    storeNormalization: async (planned) => {
      stored.push(planned);
      return {
        storeVersion: 3,
        proposals: [{ proposalId: "kpr_a", documentPath: "docs/a.md" }],
        records: [],
      };
    },
    storeCanonicalization: async () => {
      throw new Error("not expected");
    },
  };
  return { store, stored };
}

async function apply(store: ConvergenceKnowledgeStore) {
  const state = {
    obligationId: "kconv_1",
    snapshotHash: "sha256:snapshot",
    stageData: {
      normalizationBatch: { batchId: "batch", candidateId, paths: ["docs/a.md"] },
      normalizationAcceptedCandidateId: candidateId,
      normalizationCursor: "docs/0.md",
      normalizationReview: {
        reviewerAgentId: "agt_reviewer",
        decisions: [{ operationId: "op_a", decision: "approve", sourceContentHash: "sha256:a" }],
      },
    },
  };
  const context = {
    storage: { paths: { repositoryRoot: "/repository" }, artifacts: {} },
    assertSourceExact: () => undefined,
    knowledgeStore: store,
  };
  return (await applyNormalizationBatch(context as never, state as never, () => undefined)) as {
    nextStage?: string;
    approvedEffects?: unknown;
    proof?: unknown;
  };
}

it("stores the reviewed plan as proposals instead of applying it", async () => {
  const { store, stored } = knowledgeStore();
  const result = await apply(store);
  expect(stored).toEqual([plan]);
  expect(applyDocumentNormalizationPlan).not.toHaveBeenCalled();
  // Both plans, the reviewed one and the exact check, read the store's records.
  expect(vi.mocked(createDocumentNormalizationPlan).mock.calls.map(([input]) => input)).toEqual([
    expect.objectContaining({ storedRecords: [record] }),
    expect.objectContaining({ storedRecords: [record] }),
  ]);
  expect(inspectConfiguredDocumentNormalization).toHaveBeenCalledWith({
    repositoryRoot: "/repository",
    storedRecords: [record],
  });
  expect(result.nextStage).toBe("lifecycle_verification");
  expect(result.approvedEffects).toBeUndefined();
  expect(result.proof).toMatchObject({
    status: "stored_as_proposals",
    planId: "knormplan_1",
    stored: { storeVersion: 3 },
  });
});

it("generates again while pending documents remain in the store's view", async () => {
  vi.mocked(inspectConfiguredDocumentNormalization).mockResolvedValue({
    pendingDocuments: ["docs/b.md"],
  } as never);
  const result = await apply(knowledgeStore().store);
  expect(result.nextStage).toBe("normalization_generation");
});
