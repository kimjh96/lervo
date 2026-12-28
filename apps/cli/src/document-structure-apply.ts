import { randomUUID } from "node:crypto";

import {
  canonicalJson,
  lintRepositoryKnowledge,
  lostPublications,
  type RepositorySupplementalSource,
} from "@lervo/repository-knowledge";
import { lifecycleChangedPaths, lifecyclePlannedWrites } from "@lervo/repository-knowledge-runtime";
import { openProjectStorage } from "@lervo/project-storage";

import { applyCrossCheckedEffect, crossCheckedEffectLines } from "./cross-checked-effect.js";
import type { CrossCheckPlan } from "./plan-cross-check.js";
import type { CliIo } from "./types.js";

/** The fields every document structure plan shares (ADR-0181 delete, ADR-0182 move, ADR-0183 split, ADR-0184 merge). */
export interface DocumentStructurePlan {
  planId: string;
  operationId: string;
  approvalHash: string;
  projectId: string;
  sourceSnapshotId: string;
  policyHash: string;
  coverage: unknown;
  registryDigest: string;
  afterRegistryDigest: string;
  operations: ReadonlyArray<{ path: string; action: string; destinationPath?: string }>;
}

export interface DocumentStructureOperation<Plan extends DocumentStructurePlan, Receipt> {
  operation: "move" | "merge" | "split" | "delete";
  plan: Plan;
  /** The one-line reason the notice carries. */
  reason: string;
  conceptIds: { created: string[]; updated: string[]; deprecated: string[] };
  counts(receipt: Receipt): { created: number; updated: number; unchanged: number };
  apply(input: {
    approvedOperationId: string;
    approvedHash: string;
    now: Date;
    supplementalSources: RepositorySupplementalSource[];
    recordApplied: (receipt: Receipt & { appliedAt: string }) => Promise<void>;
    onWritesKept: () => void;
  }): Promise<Receipt>;
  describe(receipt: Receipt): string;
}

/**
 * ADR-0561 for a document structure operation: an independent cross-check of the exact plan, then
 * the effect. Its backup holds every path's bytes first, a deleted document's included, so the
 * backup's undo brings it back; the change stays in the working tree (ADR-0708).
 */
export async function applyDocumentStructureOperation<
  Plan extends DocumentStructurePlan,
  Receipt extends { planId: string },
>(input: {
  repositoryRoot: string;
  structure: DocumentStructureOperation<Plan, Receipt>;
  supplementalSources: RepositorySupplementalSource[];
  provider?: "codex" | "claude";
  json: boolean;
  io: CliIo;
  crossCheckPlan: CrossCheckPlan;
}): Promise<number> {
  const { structure, repositoryRoot } = input;
  const { plan } = structure;
  const changedPaths = lifecycleChangedPaths(plan);
  const storage = await openProjectStorage(repositoryRoot);
  try {
    if (
      storage.events
        .list()
        .some(
          (event) =>
            event.type === "knowledge.materialization.applied" &&
            event.payload.planId === plan.planId,
        )
    )
      throw new Error(`The same document ${structure.operation} plan was already applied.`);
    const identity = randomUUID().replaceAll("-", "");
    const { receipt, report } = await applyCrossCheckedEffect({
      crossCheckPlan: input.crossCheckPlan,
      repositoryRoot,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
      plan,
      writes: lifecyclePlannedWrites(plan),
      notice: { effect: "document_structure", planId: plan.planId, reason: structure.reason },
      apply: async (onWritesKept) => {
        return structure.apply({
          onWritesKept,
          // The plan's own content binding; the cross-check above agreed with these exact bytes.
          approvedOperationId: plan.operationId,
          approvedHash: plan.approvalHash,
          now: new Date(),
          supplementalSources: input.supplementalSources,
          recordApplied: async (applied) => {
            const validation = await lintRepositoryKnowledge(repositoryRoot, {
              allowTransactionPlanId: plan.planId,
              supplementalSources: input.supplementalSources,
            });
            const lost = lostPublications(validation, (issue) => changedPaths.includes(issue.path));
            if (validation.coverage !== "complete" || !validation.valid || lost.length > 0)
              throw new Error(
                `Deterministic lint failed after the document ${structure.operation}.`,
              );
            const validationArtifact = await storage.artifacts.put(canonicalJson(validation));
            const { created, updated, deprecated } = structure.conceptIds;
            const counts = structure.counts(applied);
            storage.events.append({
              eventId: `evt_${identity}`,
              projectId: plan.projectId,
              runId: `run_${identity}`,
              sessionId: `ses_${identity}`,
              type: "knowledge.materialization.applied",
              occurredAt: applied.appliedAt,
              actor: { kind: "user" },
              schemaVersion: 1,
              policyVersion: plan.policyHash,
              payload: {
                operation: `document_structure_${structure.operation}`,
                planId: plan.planId,
                sourceSnapshotId: plan.sourceSnapshotId,
                policyHash: plan.policyHash,
                compilerId: "lervo.document-structure",
                compilerVersion: "1",
                approvalDigest: plan.approvalHash,
                coverage: plan.coverage,
                bundleIds: [],
                createdConceptIds: created.slice(0, 256),
                updatedConceptIds: updated.slice(0, 256),
                deprecatedConceptIds: deprecated.slice(0, 256),
                conceptListTruncated: created.length + updated.length + deprecated.length > 256,
                resultArtifactId: null,
                resultArtifactHash: null,
                createdCount: counts.created,
                updatedCount: counts.updated,
                unchangedCount: counts.unchanged,
                beforeRegistryDigest: plan.registryDigest,
                afterRegistryDigest: plan.afterRegistryDigest,
                validationReportId: `klint_${validationArtifact.contentHash.slice("sha256:".length, "sha256:".length + 24)}`,
                validationReportHash: validationArtifact.contentHash,
                appliedAt: applied.appliedAt,
              },
            });
          },
        });
      },
    });
    input.io.stdout(
      input.json
        ? `${JSON.stringify({ ...receipt, notice: report }, null, 2)}\n`
        : `${structure.describe(receipt)}\n${crossCheckedEffectLines(report).join("\n")}\n`,
    );
  } finally {
    await storage.close();
  }
  return 0;
}
