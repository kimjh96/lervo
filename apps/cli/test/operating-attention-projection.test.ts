import {
  assessWorkstreamFreshness,
  type CanonicalizationCandidateInspection,
} from "@lervo/repository-knowledge";
import type { WorkstreamSnapshot } from "@lervo/schemas";
import { calculateRepositoryReplicaDivergenceId } from "@lervo/sync";
import { describe, expect, it } from "vitest";

import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import type { FailureIdentity } from "../src/work-save-failures.js";

const workstream: WorkstreamSnapshot = {
  schemaVersion: 1,
  workstreamId: "wks_0123456789abcdef01234567",
  revision: 3,
  status: "blocked",
  title: "Attention fixture",
  objective: "Surface bounded action items.",
  nextActions: [],
  blockers: ["A current owner has not been assigned."],
  references: [],
  pendingDecisions: [
    {
      decisionId: "wdec_0123456789abcdef",
      question: "Which current target should be used?",
      choices: [
        { choiceId: "first", label: "First", consequence: "Use the first target." },
        { choiceId: "second", label: "Second", consequence: "Use the second target." },
      ],
      recommendedChoiceId: "first",
      blocking: true,
    },
  ],
  pendingApprovals: [
    {
      approvalId: "wapr_0123456789abcdef",
      kind: "repository_bytes",
      summary: "Approve the exact canonical target bytes.",
      bindingHash: `sha256:${"a".repeat(64)}`,
      blocking: true,
    },
  ],
  origin: {
    kind: "created",
    sourceArtifactId: null,
    sourceContentHash: null,
    sourcePathDigest: null,
  },
  updatedAt: "2026-09-04T00:00:00.000Z",
};

const currentFreshness = assessWorkstreamFreshness({
  snapshot: workstream,
  headDistance: { status: "not_recorded" },
  observedAt: new Date("2026-09-04T00:01:00.000Z"),
});

function candidate(
  observedState: CanonicalizationCandidateInspection["observedState"],
): CanonicalizationCandidateInspection {
  return {
    schemaVersion: 1,
    candidateId: "kcanon_0123456789abcdef01234567",
    state: observedState === "stale" ? "candidate" : observedState,
    observedState,
    beforeRevision: `sha256:${"b".repeat(64)}`,
    afterRevision: `sha256:${"c".repeat(64)}`,
    sourceBindings: [
      {
        path: "apps/cli/src/example.ts",
        beforeHash: `sha256:${"d".repeat(64)}`,
        afterHash: `sha256:${"e".repeat(64)}`,
        responsibility: "architecture_or_specification",
      },
    ],
    recommendedRoots: ["docs/specs"],
    createdAt: "2026-09-04T00:00:00.000Z",
    review: null,
    promotion: null,
    contentHash: `sha256:${"f".repeat(64)}`,
  };
}

describe("operating attention projection", () => {
  it("keeps one lifecycle item while the cause of its failed inspection differs (ADR-1008)", () => {
    const itemIds = (
      [
        undefined,
        { code: "deadline_exceeded" },
        { code: null, errorName: "TypeError" },
      ] satisfies Array<FailureIdentity | undefined>
    ).map((cause) => {
      const report = createOperatingAttentionReport({
        projectId: "prj_0123456789abcdef",
        workstream,
        workstreamFreshness: currentFreshness,
        canonicalization: { coverage: "complete", candidates: [] },
        knowledgeLifecycle: {
          coverage: "cached",
          issues: [
            {
              code: "repository_knowledge_inspection_failed",
              command: "lervo knowledge lint",
              ...(cause === undefined ? {} : { cause }),
            },
          ],
        },
        observedAt: new Date("2026-09-04T00:01:00.000Z"),
      });
      return report.items.find((item) => item.kind === "knowledge_lifecycle")?.itemId;
    });

    expect(itemIds[0]).toMatch(/^knowledge_lifecycle_[0-9a-f]{24}$/u);
    expect(new Set(itemIds).size).toBe(1);
  });

  it("holds a recorded approval as Lervo debt and keeps stale and maintenance states distinct", () => {
    const report = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream,
      workstreamFreshness: currentFreshness,
      canonicalization: { coverage: "complete", candidates: [candidate("stale")] },
      knowledgeLifecycle: {
        coverage: "cached",
        issues: [
          {
            code: "document_normalization_pending",
            command: "lervo migrate knowledge --provider codex",
          },
        ],
      },
      observedAt: new Date("2026-09-04T00:01:00.000Z"),
    });

    expect(report).toMatchObject({
      status: "action_required",
      coverage: { workstream: "current", knowledgeLifecycle: "cached" },
      summary: { totalCount: 5, blockingCount: 1, userActionCount: 0, staleCount: 1 },
    });
    expect(report.items[0]!.kind).toBe("workstream_blocker");
    // ADR-0561: a recorded approval is the working agent's debt, never an owner approval.
    expect(report.items.find((item) => item.kind === "workstream_approval")).toMatchObject({
      state: "lervo_debt",
      requiresUserAction: false,
      blocking: false,
      attribution: { actor: "working agent", consequence: null },
    });
    expect(report.items.find((item) => item.kind === "workstream_decision")).toMatchObject({
      requiresUserAction: false,
      attribution: { actor: "principal proxy", recommendation: "first" },
    });
    expect(report.items.find((item) => item.kind === "canonicalization_review")).toMatchObject({
      state: "stale",
      actionOwner: "reviewer",
      requiresUserAction: false,
      sourcePaths: ["apps/cli/src/example.ts"],
      outcomeKind: null,
      proposedTargetPaths: [],
      hasProposedContent: false,
    });
    // Normalization debt is agent work in every repository-changing turn, never a reviewer queue.
    expect(report.items.find((item) => item.kind === "knowledge_lifecycle")).toMatchObject({
      actionOwner: "agent",
      requiresUserAction: false,
      issueCode: "document_normalization_pending",
    });
  });

  it("attributes reviewed lifecycle plans to Lervo's own cross-check, never the owner (ADR-0561)", () => {
    const report = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: {
        coverage: "cached",
        issues: [
          "instruction_canonical_bootstrap_review_required",
          "repository_layout_review_required",
          "claude_instruction_bridge_review_required",
        ].map((code) => ({ code, command: "lervo migrate knowledge" })),
      },
      observedAt: new Date("2026-11-02T00:00:00.000Z"),
    });
    const lifecycle = report.items.filter((item) => item.kind === "knowledge_lifecycle");
    expect(lifecycle).toHaveLength(3);
    for (const item of lifecycle)
      expect(item).toMatchObject({ actionOwner: "agent", requiresUserAction: false });
    expect(report.summary.userActionCount).toBe(0);
  });

  it("excludes terminal canonicalization states and keeps the digest independent of observation time", () => {
    const first = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [candidate("promoted")] },
      knowledgeLifecycle: { coverage: "cached", issues: [] },
      observedAt: new Date("2026-09-04T00:01:00.000Z"),
    });
    const second = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [candidate("promoted")] },
      knowledgeLifecycle: { coverage: "cached", issues: [] },
      observedAt: new Date("2026-09-04T00:02:00.000Z"),
    });

    expect(first.status).toBe("current");
    expect(first.items).toEqual([]);
    expect(first.reportDigest).toBe(second.reportDigest);
    expect(first.limitations).toContain(
      "Unavailable source coverage is unknown, not current or empty.",
    );
  });

  it("treats an unavailable source as action required instead of an empty success", () => {
    const report = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "unavailable", candidates: [] },
      knowledgeLifecycle: { coverage: "unavailable", issues: [] },
      observedAt: new Date("2026-09-04T00:01:00.000Z"),
    });

    expect(report).toMatchObject({
      status: "action_required",
      coverage: {
        workstream: "missing",
        canonicalization: "unavailable",
        knowledgeLifecycle: "unavailable",
      },
      summary: { totalCount: 0 },
    });
  });

  it("never reads as current from a lifecycle recorded for an earlier revision (ADR-0923)", () => {
    const report = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: {
        coverage: "earlier",
        issues: [],
        recordedAt: new Date("2026-09-04T00:00:00.000Z"),
      },
      observedAt: new Date("2026-09-04T00:01:00.000Z"),
    });

    expect(report.status).toBe("action_required");
    expect(report.coverage.knowledgeLifecycle).toBe("earlier");
    expect(report.limitations.join("\n")).toContain("recorded at 2026-09-04T00:00:00.000Z");
  });

  it("projects an open repository replica divergence as Lervo debt, never owner work (ADR-0561)", () => {
    const localSnapshotHash = `sha256:${"a".repeat(64)}`;
    const peerSnapshotHash = `sha256:${"b".repeat(64)}`;
    const divergence = {
      divergenceId: calculateRepositoryReplicaDivergenceId(localSnapshotHash, peerSnapshotHash),
      replicaId: "project",
      localSnapshotHash,
      peerSnapshotHash,
      commonSnapshotHash: null,
      reason: "conflicting_paths" as const,
      conflictPathCount: 1,
      conflictPaths: ["source.ts"],
      openedAt: "2026-10-05T00:00:00.000Z",
    };
    const report = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [] },
      knowledgeLifecycle: { coverage: "cached", issues: [] },
      repositoryReplicaDivergence: divergence,
      observedAt: new Date("2026-10-05T00:01:00.000Z"),
    });

    expect(report.status).toBe("action_required");
    expect(report.items).toEqual([
      expect.objectContaining({
        kind: "repository_replica_divergence",
        divergenceId: divergence.divergenceId,
        state: "lervo_debt",
        actionOwner: "agent",
        requiresUserAction: false,
        conflictPaths: ["source.ts"],
      }),
    ]);
    expect(report.items[0]!.recordedInstruction).toContain("lervo/replica-backup");
    expect(report.items[0]!.instruction).not.toContain("--prefer");
  });

  it("projects draft availability and target coordinates without exposing proposed content", () => {
    const withDraft = candidate("pending");
    withDraft.outcome = {
      schemaVersion: 1,
      kind: "review_draft",
      summary: "Update the execution contract.",
      drafts: [
        {
          targetPath: "docs/specs/execution.md",
          sourcePaths: ["apps/cli/src/example.ts"],
          proposedMarkdown: "PRIVATE PROPOSED CONTENT",
          proposedContentHash: `sha256:${"1".repeat(64)}`,
        },
      ],
    };
    const report = createOperatingAttentionReport({
      projectId: "prj_0123456789abcdef",
      workstream: null,
      workstreamFreshness: null,
      canonicalization: { coverage: "complete", candidates: [withDraft] },
      knowledgeLifecycle: { coverage: "cached", issues: [] },
      observedAt: new Date("2026-09-04T00:01:00.000Z"),
    });

    expect(report.items[0]).toMatchObject({
      outcomeKind: "review_draft",
      proposedTargetPaths: ["docs/specs/execution.md"],
      hasProposedContent: true,
    });
    expect(JSON.stringify(report)).not.toContain("PRIVATE PROPOSED CONTENT");
  });
});
