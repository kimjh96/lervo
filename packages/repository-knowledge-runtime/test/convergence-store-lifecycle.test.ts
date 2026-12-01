// Lifecycle effects under the store's authority (ADR-0687): Lervo writes no repository byte on its
// own, so a layout move, an instruction bootstrap, or a bridge is not applied, and only a plan that
// writes Lervo's private state still applies. Lifecycle verification reads the store's records.
import {
  createKnowledgeInstructionBootstrapPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  inspectConfiguredDocumentNormalization,
  inspectRepositoryKnowledgeCurrency,
  lintRepositoryKnowledge,
} from "@lervo/repository-knowledge";
import { beforeEach, expect, it, vi } from "vitest";

import type { ConvergenceKnowledgeStore } from "../src/convergence-store-results.js";
import { applyLifecycleEffect } from "../src/lifecycle-effect-hold.js";
import { verifyConvergenceLifecycle } from "../src/lifecycle-final.js";
import { prepareConvergenceLifecycle } from "../src/lifecycle-prefix.js";

vi.mock("@lervo/repository-knowledge", async (load) => ({
  ...(await load<typeof import("@lervo/repository-knowledge")>()),
  scanCompleteConfiguredRepositoryKnowledge: vi.fn(async () => ({})),
  createKnowledgeInstructionBootstrapPlan: vi.fn(),
  createRepositoryLayoutMigrationPlan: vi.fn(),
  createKnowledgeInstructionBridgePlan: vi.fn(),
  createKnowledgeMigrationPlan: vi.fn(),
  inspectConfiguredDocumentNormalization: vi.fn(),
  inspectRepositoryKnowledgeCurrency: vi.fn(),
  lintRepositoryKnowledge: vi.fn(),
}));
vi.mock("../src/document-route-resolution-context.js", () => ({
  inspectDocumentRouteResolutionContext: vi.fn(async () => ({})),
}));
vi.mock("../src/document-route-classification.js", () => ({
  classifyDeferredDocumentRoutes: vi.fn(async () => 0),
}));
vi.mock("../src/document-deferral-health.js", () => ({
  observeDocumentDeferrals: vi.fn(async () => undefined),
}));
vi.mock("../src/delegation.js", () => ({
  assertConvergenceDelegation: vi.fn(async () => ({ canonicalRoots: [], normalizationRoots: [] })),
  pathWithinConvergenceRoots: vi.fn(() => true),
}));
vi.mock("../src/candidate-resolution.js", () => ({
  resolveConvergenceCandidates: vi.fn(async () => null),
}));
vi.mock("../src/settled-output-boundary.js", () => ({
  commitSettledOutputsAtBoundary: vi.fn(async () => null),
}));
vi.mock("../src/convergence-parking.js", async (load) => ({
  ...(await load<typeof import("../src/convergence-parking.js")>()),
  carriedParkedSources: vi.fn(async () => []),
}));
vi.mock("../src/knowledge-effect-guard.js", () => ({
  knowledgeEffectPreflight: vi.fn(async () => null),
}));
vi.mock("../src/lifecycle-effect-hold.js", async (load) => ({
  ...(await load<typeof import("../src/lifecycle-effect-hold.js")>()),
  applyLifecycleEffect: vi.fn(async () => ({ receipt: {}, commit: null })),
}));
// The checkout's ignore rules, as `git check-ignore` reads them in a migrated repository.
vi.mock("../src/store-authority-write-boundary.js", () => ({
  storeAuthorityMayWrite: vi.fn(async (_root: string, paths: string[]) =>
    paths.every((path) => path.startsWith(".lervo/state/") || path.startsWith("docs/knowledge/")),
  ),
}));
vi.mock("../src/workforce.js", () => ({
  withConvergenceAssignment: vi.fn(async (input: { run(authority: unknown): unknown }) =>
    input.run({
      agent: { agentId: "agt_writer" },
      delegation: { canonicalRoots: [], normalizationRoots: [] },
      assertCurrent: async () => undefined,
    }),
  ),
}));
vi.mock("../src/stage-receipt.js", () => ({
  completeConvergenceStage: vi.fn(async (input: unknown) => input),
  waitingConvergenceStage: vi.fn(async (input: object) => ({ ...input, waiting: true })),
}));
vi.mock("../src/source-observation.js", () => ({
  convergenceSourceObservation: vi.fn(() => ({
    current: () => ({ snapshotHash: "sha256:s", sources: [] }),
  })),
}));

const record = { path: ".lervo/knowledge/document-normalizations/aa/r.yaml", content: "r\n" };
const knowledgeStore: ConvergenceKnowledgeStore = {
  version: async () => 0,
  normalizationRecords: async () => [record],
  storeNormalization: async () => {
    throw new Error("not expected");
  },
  storeCanonicalization: async () => {
    throw new Error("not expected");
  },
};
const state = {
  obligationId: "kconv_1",
  snapshotHash: "sha256:s",
  baseline: { projectId: "prj_x", delegationHash: null, policyHash: "sha256:p", sources: [] },
  stageData: {},
};
const context = (store?: ConvergenceKnowledgeStore) => ({
  storage: { paths: { repositoryRoot: "/repository" }, artifacts: {}, events: {} },
  provider: "claude",
  assertSourceExact: () => undefined,
  ...(store === undefined ? {} : { knowledgeStore: store }),
});

beforeEach(() => {
  vi.mocked(createKnowledgeInstructionBootstrapPlan)
    .mockReset()
    .mockResolvedValue({
      status: "blocked",
      planId: "kbootstrap_1",
      operations: [{ path: "AGENTS.md", action: "update" }],
    } as never);
  vi.mocked(createRepositoryLayoutMigrationPlan)
    .mockReset()
    .mockResolvedValue({ status: "current" } as never);
  vi.mocked(createKnowledgeInstructionBridgePlan)
    .mockReset()
    .mockResolvedValue({ status: "current", operations: [] } as never);
  vi.mocked(createKnowledgeMigrationPlan)
    .mockReset()
    .mockResolvedValue({ planId: "kplan_1", operations: [] } as never);
  vi.mocked(inspectRepositoryKnowledgeCurrency)
    .mockReset()
    .mockResolvedValue({ current: false, snapshotHash: "sha256:k", reasons: [] } as never);
  vi.mocked(inspectConfiguredDocumentNormalization)
    .mockReset()
    .mockResolvedValue({ pendingDocuments: [] } as never);
  vi.mocked(lintRepositoryKnowledge)
    .mockReset()
    .mockResolvedValue({ coverage: "complete", valid: true } as never);
  vi.mocked(applyLifecycleEffect).mockClear();
});

it("applies no layout or bootstrap plan before assessment under the store's authority", async () => {
  // Over the repository, the same blocked bootstrap stops the stage for attention.
  expect(await prepareConvergenceLifecycle(context() as never, state as never, () => {})).toEqual(
    expect.objectContaining({ waiting: true, reason: "knowledge_lifecycle_blocked" }),
  );
  expect(
    await prepareConvergenceLifecycle(context(knowledgeStore) as never, state as never, () => {}),
  ).toBeNull();
});

it("still takes a prefix plan of files Git ignores under the store's authority", async () => {
  vi.mocked(createKnowledgeInstructionBootstrapPlan).mockResolvedValue({
    status: "blocked",
    planId: "kbootstrap_1",
    operations: [{ path: "docs/knowledge/index.md", action: "create" }],
  } as never);
  expect(
    await prepareConvergenceLifecycle(context(knowledgeStore) as never, state as never, () => {}),
  ).toEqual(expect.objectContaining({ waiting: true, reason: "knowledge_lifecycle_blocked" }));
});

it("reports a bridge it may not write as pending lifecycle work, reading the store's records", async () => {
  vi.mocked(createKnowledgeInstructionBridgePlan).mockResolvedValue({
    status: "review_required",
    planId: "kbridge_1",
    profile: {},
    operations: [{ path: "AGENTS.md", action: "update" }],
  } as never);
  vi.mocked(inspectRepositoryKnowledgeCurrency).mockResolvedValue({
    current: false,
    snapshotHash: "sha256:k",
    reasons: ["instruction_bridge_pending"],
  } as never);
  const result = (await verifyConvergenceLifecycle(
    context(knowledgeStore) as never,
    state as never,
    () => {},
  )) as unknown as { waiting?: true; reason?: string; dependency?: { currency?: unknown } };
  expect(applyLifecycleEffect).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    waiting: true,
    reason: "knowledge_lifecycle_incomplete",
    dependency: { currency: { reasons: ["instruction_bridge_pending"] } },
  });
  expect(inspectRepositoryKnowledgeCurrency).toHaveBeenCalledWith("/repository", {
    storedNormalizationRecords: [record],
  });
  expect(inspectConfiguredDocumentNormalization).toHaveBeenCalledWith({
    repositoryRoot: "/repository",
    storedRecords: [record],
  });
});

it("still applies a plan that writes only files Git ignores", async () => {
  vi.mocked(createKnowledgeMigrationPlan).mockResolvedValue({
    planId: "kplan_1",
    operations: [
      { path: ".lervo/state/knowledge/current/structural/a.yaml", action: "create" },
      { path: "docs/knowledge/index.md", action: "create" },
      { path: "README.md", action: "unchanged" },
    ],
  } as never);
  const result = (await verifyConvergenceLifecycle(
    context(knowledgeStore) as never,
    state as never,
    () => {},
  )) as unknown as { proof?: { status?: string } };
  expect(applyLifecycleEffect).toHaveBeenCalledOnce();
  expect(result.proof?.status).toBe("ordered_lifecycle_applied");
});

it("does not apply a migration plan that also deletes a tracked file", async () => {
  vi.mocked(createKnowledgeMigrationPlan).mockResolvedValue({
    planId: "kplan_1",
    operations: [
      { path: ".lervo/state/knowledge/current/structural/a.yaml", action: "create" },
      { path: ".lervo/knowledge/concepts/aa/concept_x.yaml", action: "delete" },
    ],
  } as never);
  await verifyConvergenceLifecycle(context(knowledgeStore) as never, state as never, () => {});
  expect(applyLifecycleEffect).not.toHaveBeenCalled();
});
