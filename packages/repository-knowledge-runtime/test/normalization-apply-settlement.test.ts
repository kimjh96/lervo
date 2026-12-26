import { createHash } from "node:crypto";

import type { AssignmentPathRefusal } from "@lervo/agent-workforce";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyNormalizationBatch } from "../src/normalization-apply-stage.js";
import { KnowledgeConvergenceRuntimeError } from "../src/failure.js";

const world = vi.hoisted(() => ({
  applyError: null as unknown,
  /** What each verification of the rolled-back bytes throws, or null when it passes. */
  verificationError: null as unknown,
  verifications: 0,
  claims: 0,
  pending: [] as string[],
  held: [] as string[],
}));

const writes = ["docs/a.md", "docs/a/detail.md", "docs/b.md"];

vi.mock("@lervo/agent-workforce", async (load) => ({
  ...(await load<typeof import("@lervo/agent-workforce")>()),
  listAssignments: async () => [],
  readAssignmentClaimRefusals: async (input: { assignment: { expectedPaths: string[] } }) =>
    input.assignment.expectedPaths
      .filter((path) => world.held.includes(path))
      .map((path): AssignmentPathRefusal => ({
        code: "path_changed_unsealed",
        path,
        holderAgentId: "agt_holder",
        holderAssignmentId: "asn_holder",
        holderWorkspaceId: "wsp_holder",
      })),
}));
vi.mock("@lervo/repository-knowledge", async (load) => ({
  ...(await load<typeof import("@lervo/repository-knowledge")>()),
  loadDocumentNormalizationCandidate: async () => ({
    candidateId: "knorm_1f9ec48430c45c03b588263a",
    items: [
      {
        operationId: "op_a",
        sourcePath: "docs/a.md",
        sourceContentHash: "sha256:a",
        outputs: [{ path: "docs/a.md" }, { path: "docs/a/detail.md" }],
      },
      {
        operationId: "op_b",
        sourcePath: "docs/b.md",
        sourceContentHash: "sha256:b",
        outputs: [{ path: "docs/b.md" }],
      },
    ],
  }),
  createDocumentNormalizationPlan: async () => ({
    operations: [
      ...writes.map((path) => ({ action: "update", path })),
      { action: "unchanged", path: "docs/index.md" },
    ],
  }),
  lintRepositoryKnowledge: async () => ({}),
  applyDocumentNormalizationPlan: async () => {
    if (world.applyError === null) return { created: [], updated: writes, deleted: [] };
    throw world.applyError;
  },
  inspectConfiguredDocumentNormalization: async () => ({ pendingDocuments: world.pending }),
}));
vi.mock("../src/stage-receipt.js", () => ({
  completeConvergenceStage: async (input: unknown) => input,
}));
vi.mock("../src/source-observation.js", () => ({ convergenceSourceObservation: () => ({}) }));
vi.mock("../src/stage-verification.js", () => ({
  verifyConvergenceEffect: async () => {
    world.verifications += 1;
    if (world.verificationError !== null) throw world.verificationError;
    return ["sha256:passed"];
  },
}));
vi.mock("../src/delegation.js", async (load) => ({
  ...(await load<typeof import("../src/delegation.js")>()),
  assertConvergenceDelegation: async () => ({ normalizationRoots: ["docs"] }),
}));
vi.mock("../src/convergence-parking.js", async (load) => ({
  ...(await load<typeof import("../src/convergence-parking.js")>()),
  carriedParkedSources: async () => [],
}));
vi.mock("../src/workforce.js", () => ({
  withConvergenceAssignment: async (input: { run(authority: unknown): unknown }) => {
    world.claims += 1;
    return input.run({
      agent: { agentId: "agt_writer" },
      delegation: { normalizationRoots: ["docs"] },
      assertCurrent: async () => undefined,
    });
  },
}));

const suiteResult = {
  suiteId: "knowledge",
  commands: [{ commandId: "knowledge-lint", status: "failed", exitCode: 1, durationMs: 4000 }],
};
const suiteBytes = Buffer.from(JSON.stringify(suiteResult));
const failedSuite = `sha256:${createHash("sha256").update(suiteBytes).digest("hex")}`;

function verificationFailed(code = "knowledge_verification_failed") {
  return Object.assign(new KnowledgeConvergenceRuntimeError(code), { dependencyHash: failedSuite });
}

const context = {
  storage: {
    paths: { repositoryRoot: "/repository" },
    artifacts: { get: async () => suiteBytes },
  },
  assertSourceExact: () => undefined,
};

interface Settled {
  nextStage: string;
  stageData: Record<string, unknown>;
  proof: Record<string, unknown>;
}

/** `unassessed` leaves the canonical cursor before the last document of the baseline. */
async function apply(
  stageData: Record<string, unknown> = {},
  { unassessed = false } = {},
): Promise<Settled> {
  const decision = (operationId: string, sourceContentHash: string) => ({
    operationId,
    decision: "approve",
    sourceContentHash,
  });
  return (await applyNormalizationBatch(
    context as never,
    {
      obligationId: "kconv_1",
      snapshotHash: "sha256:snapshot",
      baseline: {
        sources: ["a", "b", "c"].map((name) => ({
          path: `docs/${name}.md`,
          contentHash: `sha256:${name}`,
          kind: "text",
        })),
      },
      stageData: {
        normalizationBatch: { batchId: "batch", paths: ["docs/a.md", "docs/b.md"] },
        normalizationAcceptedCandidateId: "knorm_1f9ec48430c45c03b588263a",
        canonicalOffset: unassessed ? 2 : 3,
        normalizationCursor: "docs/0.md",
        normalizationReview: {
          reviewerAgentId: "agt_reviewer",
          decisions: [decision("op_a", "sha256:a"), decision("op_b", "sha256:b")],
        },
        ...stageData,
      },
    } as never,
    () => undefined,
  )) as unknown as Settled;
}

beforeEach(() => {
  world.applyError = verificationFailed();
  world.verificationError = null;
  world.verifications = 0;
  world.claims = 0;
  world.pending = ["docs/a.md", "docs/b.md", "docs/c.md"];
  world.held = [];
});

describe("a batch the repository's verification refuses", () => {
  it("is rejected with the failed command when the repository passes without it", async () => {
    const result = await apply({
      normalizationRejections: {
        "docs/b.md": { contentHash: "sha256:b", attempts: 1, reasons: ["Earlier."] },
      },
    });
    expect(result.nextStage).toBe("normalization_generation");
    expect(result.stageData).toMatchObject({
      normalizationCursor: "docs/b.md",
      normalizationBatch: null,
      normalizationAcceptedCandidateId: null,
      normalizationReview: null,
      normalizationRejections: {
        "docs/a.md": { contentHash: "sha256:a", attempts: 0, verification: { attempts: 1 } },
        "docs/b.md": {
          contentHash: "sha256:b",
          attempts: 1,
          reasons: ["Earlier."],
          verification: { attempts: 1 },
        },
      },
    });
    const rejections = result.stageData.normalizationRejections as Record<
      string,
      { verification: { reasons: string[]; failedCommand: unknown } }
    >;
    expect(rejections["docs/a.md"]!.verification.failedCommand).toEqual({
      suiteId: "knowledge",
      commandId: "knowledge-lint",
    });
    expect(rejections["docs/a.md"]!.verification.reasons).toEqual([
      "The repository's verification suite knowledge failed at command knowledge-lint (exit code 1). It failed with this batch of 2 rewritten document(s) applied and passed without it.",
    ]);
    expect(result.proof).toMatchObject({
      status: "verification_rejected",
      failure: { suiteId: "knowledge", commandId: "knowledge-lint" },
      evidenceHash: failedSuite,
      verification: ["sha256:passed"],
    });
  });

  it("stops the stage as before when the repository fails without it too", async () => {
    world.verificationError = verificationFailed();
    await expect(apply()).rejects.toBe(world.applyError);
    expect(world.verifications).toBe(1);
  });

  it("reports a second check that could not finish as itself", async () => {
    world.verificationError = verificationFailed("knowledge_verification_timed_out");
    await expect(apply()).rejects.toBe(world.verificationError);
  });

  it("judges no other failure again", async () => {
    world.applyError = verificationFailed("knowledge_verification_timed_out");
    await expect(apply()).rejects.toBe(world.applyError);
    expect(world.verifications).toBe(0);
  });
});

describe("a batch another writer holds", () => {
  const refusedClaim = Object.assign(new Error("held"), { code: "assignment_path_conflict" });
  beforeEach(() => {
    world.applyError = refusedClaim;
  });

  it("is left for the free documents before any claim, and names the holder", async () => {
    world.held = ["docs/a.md"];
    const result = await apply();
    expect(world.claims).toBe(0);
    expect(result.nextStage).toBe("normalization_generation");
    // The cursor stays, so the free document of the same batch comes first.
    expect(result.stageData).not.toHaveProperty("normalizationCursor");
    expect(result.stageData).not.toHaveProperty("normalizationRejections");
    expect(result.stageData).toMatchObject({ normalizationBatch: null, normalizationReview: null });
    expect(result.proof).toEqual({
      status: "batch_held",
      heldPaths: {
        count: 1,
        first: [
          {
            path: "docs/a.md",
            code: "path_changed_unsealed",
            holderAgentId: "agt_holder",
            holderAssignmentId: "asn_holder",
            holderWorkspaceId: "wsp_holder",
          },
        ],
      },
    });
  });

  it("waits at the claim when no other document is free", async () => {
    world.held = ["docs/a.md", "docs/b.md", "docs/c.md"];
    await expect(apply()).rejects.toBe(refusedClaim);
    expect(world.claims).toBe(1);
  });

  it("waits at the claim when only an output is held, since generation could not leave it out", async () => {
    world.held = ["docs/a/detail.md"];
    await expect(apply()).rejects.toBe(refusedClaim);
    expect(world.claims).toBe(1);
  });
  it("goes to its claim when the held document is not written", async () => {
    world.held = ["docs/index.md"];
    const batch = { batchId: "batch", paths: ["docs/a.md", "docs/b.md", "docs/index.md"] };
    await expect(apply({ normalizationBatch: batch })).rejects.toBe(refusedClaim);
    expect(world.claims).toBe(1);
  });
});

describe("the turn after a batch while assessments remain (ADR-0958)", () => {
  const next = async (stageData: Record<string, unknown> = {}) => ({
    remaining: (await apply(stageData, { unassessed: true })).nextStage,
    passed: (await apply(stageData)).nextStage,
  });

  it("goes to assessment after an applied batch, and otherwise to what is pending", async () => {
    world.applyError = null;
    expect(await next()).toEqual({ remaining: "assessment", passed: "normalization_generation" });
    world.pending = [];
    expect(await next()).toEqual({ remaining: "assessment", passed: "lifecycle_verification" });
  });

  it("goes to assessment after a batch nothing approved, or no batch at all", async () => {
    expect(await next({ normalizationAcceptedCandidateId: null })).toEqual({
      remaining: "assessment",
      passed: "normalization_generation",
    });
    expect(await next({ normalizationBatch: null })).toEqual({
      remaining: "assessment",
      passed: "lifecycle_verification",
    });
  });

  it("goes to assessment after a rejected batch and keeps its rejection", async () => {
    const result = await apply({}, { unassessed: true });
    expect(result.nextStage).toBe("assessment");
    expect(result.stageData).toMatchObject({
      normalizationCursor: "docs/b.md",
      normalizationRejections: { "docs/a.md": { verification: { attempts: 1 } } },
    });
  });

  it.each([
    ["every document", ["docs/a.md", "docs/b.md", "docs/c.md"], 2],
    ["only an output", ["docs/a/detail.md"], 1],
  ])(
    "leaves a batch before any claim while another writer holds %s",
    async (_what, held, count) => {
      world.held = held;
      const result = await apply({}, { unassessed: true });
      expect(world.claims).toBe(0);
      expect(result.nextStage).toBe("assessment");
      expect(result.proof).toMatchObject({ status: "batch_held", heldPaths: { count } });
    },
  );
});
