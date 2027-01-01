import { resolve } from "node:path";

import { heldConceptRegistryItems, heldConceptFiles } from "./concept-registry-holds.js";
import {
  createKnowledgeMigrationPlanForScan,
  scanCompleteConfiguredRepositoryKnowledge,
} from "./compiler.js";
import {
  applyDurableKnowledgeOperations,
  type DurableKnowledgeUserFileOperation,
  type KnowledgeMaterializationCheckpoint,
} from "./durable-apply.js";
import type { DocumentDerivations } from "./document-derivations.js";
import type { PreparedScanWithFacts } from "./document-text-facts.js";
import { authorizeCurrentRepositoryDocumentLayout } from "./document-layout-enforcement.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";
import {
  instructionBridgeProfile,
  parseInstructionBridgeRecord,
  type InstructionBridgeProfile,
  instructionBridgeRecordContent,
  type InstructionBridgeProvider,
} from "./instruction-bridge-record.js";
import { createInstructionBridgeTarget } from "./instruction-bridge-target.js";
import {
  gitIgnoresBridgeTarget,
  planForIgnoredBridgeTarget,
} from "./instruction-bridge-ignored-target.js";
import {
  bridgeConceptChanges,
  bridgeRecordLocation,
  readBridgeCanonical,
  readBridgeRecord,
  readOptionalBridgeFile,
  safeBridgeStructuralOperations,
  type KnowledgeInstructionBridgePlan,
  type BridgeCanonical,
} from "./instruction-bridge-plan.js";
import { upsertRepositoryKnowledgeScanSource } from "./scanner.js";
import { unkeptConceptRegistry, type ConceptRegistryReading } from "./concept-registry-reading.js";
import {
  RepositoryKnowledgeError,
  type KnowledgeFileOperation,
  type RepositoryKnowledgeScan,
  type RepositoryKnowledgeScanOptions,
  type RepositorySource,
  type RepositorySourceUnitIdentity,
} from "./types.js";

export type { KnowledgeInstructionBridgePlan } from "./instruction-bridge-plan.js";

export interface KnowledgeInstructionBridgeReceipt {
  schemaVersion: 1;
  type: "knowledge.materialization.applied";
  operation: "instruction_bridge_update";
  planId: string;
  operationId: string;
  projectId: string;
  sourceSnapshotId: string;
  afterSourceSnapshotId: string;
  approvalHash: string | null;
  provider: InstructionBridgeProvider;
  profileId: InstructionBridgeProfile["profileId"];
  canonicalPathDigest: string;
  targetPathDigest: string;
  /** `null` when Git ignores the target and only the record was removed (ADR-0922). */
  targetAfterHash: string | null;
  bridgeId: string;
  appliedAt: string;
}

const HASH = /^sha256:[a-f0-9]{64}$/;

export function serializableKnowledgeInstructionBridgePlan(
  plan: KnowledgeInstructionBridgePlan,
): Omit<KnowledgeInstructionBridgePlan, "operations"> & {
  operations: Array<Omit<KnowledgeFileOperation | DurableKnowledgeUserFileOperation, "content">>;
} {
  return {
    ...plan,
    operations: plan.operations.map(({ content: _content, ...operation }) => operation),
  };
}

/**
 * A bridge binds the canonical entrypoint's exact bytes. While structural migration still creates
 * that entrypoint there are no bytes to bind, so the bridge waits (`null`) and is planned from the
 * snapshot the migration leaves (ADR-0872).
 */
export async function planInstructionBridgeAfterMigration(
  migration: { operations: ReadonlyArray<Pick<KnowledgeFileOperation, "path" | "action">> },
  input: Parameters<typeof createKnowledgeInstructionBridgePlan>[0],
): Promise<KnowledgeInstructionBridgePlan | null> {
  const { canonicalPath } = instructionBridgeProfile(input.provider);
  const awaitsCanonical = migration.operations.some(
    (operation) => operation.path === canonicalPath && operation.action === "create",
  );
  return awaitsCanonical ? null : createKnowledgeInstructionBridgePlan(input);
}

/** What writing the bridge record takes, and a refusal of a record another bridge wrote. */
function planBridgeRecordOperation(input: {
  path: string;
  bridgeId: string;
  content: string;
  existing: Awaited<ReturnType<typeof readBridgeRecord>>;
}): KnowledgeFileOperation {
  const { path, content, existing } = input;
  const desiredHash = sha256(content);
  const record = {
    path,
    ownership: "lervo_generated",
    mediaType: "application/yaml",
    desiredHash,
  } as const;
  if (existing === null) return { ...record, action: "create", content };
  const expectedCurrentHash = sha256(existing);
  if (expectedCurrentHash === desiredHash) return { ...record, action: "unchanged" };
  if (parseInstructionBridgeRecord(existing)?.bridgeId !== input.bridgeId)
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The existing instruction bridge record does not satisfy the profile contract.",
    );
  return { ...record, action: "update", content, expectedCurrentHash };
}

/** The provider's entrypoint as the scan holds it, or undefined when it is absent. */
function bridgeTargetSource(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  targetPath: string,
): (RepositorySource & { content: string; contentHash: string }) | undefined {
  const source = scan.sources.find((item) => item.path === targetPath);
  if (source === undefined) return undefined;
  const { status, kind, content, contentHash } = source;
  if (
    status !== "included" ||
    kind !== "instruction" ||
    contentHash === null ||
    content === undefined
  )
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The provider instruction target is not a safe included instruction.",
    );
  return { ...source, content, contentHash };
}

/** The provider file as the bridge leaves it, within the size a scan admits. */
function plannedBridgeTarget(input: {
  profile: InstructionBridgeProfile;
  canonical: BridgeCanonical;
  targetSource: ReturnType<typeof bridgeTargetSource>;
  maximumBytes: number;
}) {
  const { profile, canonical, targetSource, maximumBytes } = input;
  let target;
  try {
    target = createInstructionBridgeTarget({
      profile,
      canonicalContent: canonical.content,
      canonicalRouteBlock:
        /<!-- lervo:begin block=repository_instruction_routes schema=\d+ -->[\s\S]*?<!-- lervo:end block=repository_instruction_routes -->\n/u.exec(
          canonical.content,
        )?.[0] ?? null,
      existing:
        targetSource === undefined
          ? null
          : {
              content: targetSource.content,
              contentHash: targetSource.contentHash,
              byteCount: targetSource.byteCount,
            },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "invalid_managed_block_structure") {
      throw new RepositoryKnowledgeError(
        "knowledge_reconciliation_conflict",
        "The provider instruction target has an invalid managed-block structure.",
        undefined,
        { cause: error },
      );
    }
    throw error;
  }
  if (Buffer.byteLength(target.content) > maximumBytes) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_limit_exceeded",
      "The instruction bridge output exceeds the file-size limit.",
    );
  }
  return target;
}

type InstructionBridgeRequest = {
  repositoryRoot: string;
  provider: InstructionBridgeProvider;
  supplementalSources?: RepositoryKnowledgeScanOptions["supplementalSources"];
  derivations?: DocumentDerivations | undefined;
  /** The concept registry as the caller just read it; without it the plan reads every file. */
  preparedConcepts?: ConceptRegistryReading | undefined;
} & PreparedScanWithFacts;

export async function createKnowledgeInstructionBridgePlan(
  input: InstructionBridgeRequest,
): Promise<KnowledgeInstructionBridgePlan> {
  const root = resolve(input.repositoryRoot);
  const profile = instructionBridgeProfile(input.provider);
  const [{ policy, scan }, registry] = await Promise.all([
    scanCompleteConfiguredRepositoryKnowledge(root, {
      ...(input.supplementalSources === undefined
        ? {}
        : { supplementalSources: input.supplementalSources }),
      ...(input.preparedScan === undefined ? {} : { preparedScan: input.preparedScan }),
    }),
    input.preparedConcepts ?? unkeptConceptRegistry(root),
  ]);
  const canonical = await readBridgeCanonical({ root, scan, profile, policy });
  const targetSource = bridgeTargetSource(scan, profile.targetPath);
  // The bridge reads no concept: a held one, its target's included, binds only its digest part,
  // and the recompile leaves its file alone (ADR-0713).
  const held = await heldConceptRegistryItems(root, registry.concepts);
  if (targetSource === undefined) {
    if (await gitIgnoresBridgeTarget(root, profile.targetPath))
      return planForIgnoredBridgeTarget({
        root,
        policy,
        scan,
        documentFacts: input.documentFacts,
        registry,
        profile,
        canonical,
      });
    const existing = await readOptionalBridgeFile(
      resolve(root, profile.targetPath),
      policy.limits.maxFileBytes,
    );
    if (existing !== null)
      throw new RepositoryKnowledgeError(
        "knowledge_reconciliation_conflict",
        "The provider instruction target does not match the scan.",
      );
  }
  const target = plannedBridgeTarget({
    profile,
    canonical,
    targetSource,
    maximumBytes: policy.limits.maxFileBytes,
  });
  const targetAfterHash = sha256(target.content);
  const virtualScan = upsertRepositoryKnowledgeScanSource({
    scan,
    path: profile.targetPath,
    content: target.content,
  });
  const structural = await createKnowledgeMigrationPlanForScan({
    repositoryRoot: root,
    scan: virtualScan,
    mode: "refresh",
    heldOutputPaths: heldConceptFiles(held),
    derivations: input.derivations,
    documentFacts: input.documentFacts,
  });
  const structuralOperations = safeBridgeStructuralOperations(structural);
  const { bridgeId, bridgeRecordPath } = bridgeRecordLocation(scan.projectId, profile);
  const bridgeRecordContent = instructionBridgeRecordContent({
    bridgeId,
    profile,
    canonicalHash: canonical.contentHash,
    targetHash: targetAfterHash,
    managedContentHash: target.managedContentHash,
  });
  const bridgeRecordOperation = planBridgeRecordOperation({
    path: bridgeRecordPath,
    bridgeId,
    content: bridgeRecordContent,
    existing: await readBridgeRecord(root, bridgeRecordPath),
  });
  const targetOperation: DurableKnowledgeUserFileOperation | null =
    target.action === "unchanged"
      ? null
      : {
          path: profile.targetPath,
          action: target.action,
          ownership: "user",
          mediaType: "text/markdown",
          content: target.content,
          ...(targetSource === undefined ? {} : { expectedCurrentHash: targetSource.contentHash }),
          desiredHash: targetAfterHash,
        };
  const operations: Array<KnowledgeFileOperation | DurableKnowledgeUserFileOperation> = [
    ...structuralOperations,
    bridgeRecordOperation,
    ...(targetOperation === null ? [] : [targetOperation]),
  ];
  const { registryDigest, afterRegistryDigest, createdConceptIds, updatedConceptIds } =
    await bridgeConceptChanges(root, registry, structuralOperations);
  const operationId = stableId("kinstop", {
    projectId: scan.projectId,
    profile,
    canonicalHash: canonical.contentHash,
    targetBeforeHash: targetSource?.contentHash ?? null,
    targetAfterHash,
    managedContentHash: target.managedContentHash,
  });
  const operationBindings = operations.map(({ content: _content, ...operation }) => operation);
  const approvalHash = sha256(
    canonicalJson({
      operationId,
      action: "ensure_instruction_bridge",
      profile,
      canonical: {
        path: profile.canonicalPath,
        contentHash: canonical.contentHash,
        byteCount: canonical.byteCount,
      },
      target: {
        path: profile.targetPath,
        action: target.action,
        classification: target.classification,
        beforeHash: targetSource?.contentHash ?? null,
        afterHash: targetAfterHash,
      },
      bridgeId,
      operations: operationBindings,
    }),
  );
  const policyHash = sha256(canonicalJson(policy));
  const planId = stableId("kbridgeplan", {
    projectId: scan.projectId,
    sourceSnapshotId: scan.snapshotId,
    afterSourceSnapshotId: virtualScan.snapshotId,
    policyHash,
    registryDigest,
    afterRegistryDigest,
    operationId,
    approvalHash,
    operations: operationBindings,
  });
  const changed = operations.some((item) => item.action === "create" || item.action === "update");
  await authorizeCurrentRepositoryDocumentLayout({
    repositoryRoot: root,
    operations,
    ...(input.preparedScan === undefined ? {} : { preparedScan: input.preparedScan }),
  });
  return {
    schemaVersion: 1,
    planId,
    operationId,
    approvalHash,
    status: targetOperation !== null ? "review_required" : changed ? "ready" : "current",
    projectId: scan.projectId,
    repositoryRoot: root,
    sourceSnapshotId: scan.snapshotId,
    afterSourceSnapshotId: virtualScan.snapshotId,
    policyHash,
    coverage: scan.inventoryCoverage,
    registryDigest,
    afterRegistryDigest,
    profile,
    canonical: {
      path: profile.canonicalPath,
      contentHash: canonical.contentHash,
      byteCount: canonical.byteCount,
    },
    target: {
      path: profile.targetPath,
      action: target.action,
      beforeHash: targetSource?.contentHash ?? null,
      afterHash: targetAfterHash,
      beforeByteCount: targetSource?.byteCount ?? null,
      afterByteCount: Buffer.byteLength(target.content),
      classification: target.classification,
      managedContentHash: target.managedContentHash,
    },
    bridgeId,
    bridgeRecordPath,
    createdConceptIds,
    updatedConceptIds,
    deprecatedConceptIds: [],
    operations,
  };
}

export async function applyKnowledgeInstructionBridgePlan(input: {
  plan: KnowledgeInstructionBridgePlan;
  approvedOperationId?: string;
  approvedHash?: string;
  now: Date;
  recordApplied: (receipt: KnowledgeInstructionBridgeReceipt) => void | Promise<void>;
  supplementalSources?: RepositoryKnowledgeScanOptions["supplementalSources"];
  failureInjector?: (
    checkpoint: KnowledgeMaterializationCheckpoint,
  ) => "interrupt" | void | Promise<"interrupt" | void>;
  /** `DurableApplyInput.onWritesKept`. */
  onWritesKept?: () => void;
}): Promise<KnowledgeInstructionBridgeReceipt> {
  if (input.plan.status === "current") {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      "The instruction bridge is already current, so there is no change to apply.",
    );
  }
  if (
    input.plan.status === "review_required" &&
    (input.approvedOperationId !== input.plan.operationId ||
      input.approvedHash === undefined ||
      !HASH.test(input.approvedHash) ||
      input.approvedHash !== input.plan.approvalHash)
  ) {
    throw new RepositoryKnowledgeError(
      "knowledge_approval_required",
      "An instruction bridge change requires an operation ID and exact approval hash.",
    );
  }
  if (
    input.plan.status === "ready" &&
    (input.approvedOperationId !== undefined || input.approvedHash !== undefined)
  ) {
    throw new RepositoryKnowledgeError(
      "knowledge_approval_required",
      "Item approval is not used when an instruction bridge plan does not change the user target.",
    );
  }
  const current = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: input.plan.repositoryRoot,
    provider: input.plan.profile.provider,
    ...(input.supplementalSources === undefined
      ? {}
      : { supplementalSources: input.supplementalSources }),
  });
  if (current.planId !== input.plan.planId) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      "The instruction, bridge record, registry, policy, or source snapshot changed after planning.",
    );
  }
  const receipt: KnowledgeInstructionBridgeReceipt = {
    schemaVersion: 1,
    type: "knowledge.materialization.applied",
    operation: "instruction_bridge_update",
    planId: current.planId,
    operationId: current.operationId,
    projectId: current.projectId,
    sourceSnapshotId: current.sourceSnapshotId,
    afterSourceSnapshotId: current.afterSourceSnapshotId,
    approvalHash: current.status === "review_required" ? current.approvalHash : null,
    provider: current.profile.provider,
    profileId: current.profile.profileId,
    canonicalPathDigest: sha256(current.canonical.path),
    targetPathDigest: sha256(current.target.path),
    targetAfterHash: current.target.afterHash,
    bridgeId: current.bridgeId,
    appliedAt: input.now.toISOString(),
  };
  return applyDurableKnowledgeOperations({
    repositoryRoot: current.repositoryRoot,
    projectId: current.projectId,
    planId: current.planId,
    operations: current.operations,
    documentLayoutPermit: await authorizeCurrentRepositoryDocumentLayout({
      repositoryRoot: current.repositoryRoot,
      operations: current.operations,
    }),
    receipt,
    recordApplied: input.recordApplied,
    ...(input.failureInjector === undefined ? {} : { failureInjector: input.failureInjector }),
    ...(input.onWritesKept === undefined ? {} : { onWritesKept: input.onWritesKept }),
  });
}
