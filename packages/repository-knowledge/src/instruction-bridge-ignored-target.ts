// The bridge plan of a repository whose Git ignores the provider entrypoint (ADR-0922). Such a file
// belongs to one checkout: the scan never reads it and no commit carries it, so a tracked record
// can never hold for another checkout. Lervo keeps no bridge there and takes back its own record.
import { createKnowledgeMigrationPlanForScan } from "./compiler.js";
import { heldConceptFiles, heldConceptRegistryItems } from "./concept-registry-holds.js";
import { authorizeCurrentRepositoryDocumentLayout } from "./document-layout-enforcement.js";
import type { DocumentTextFactsReader } from "./document-text-facts.js";
import { gitIgnoreObservation } from "./git-ignored-status.js";
import {
  bridgeConceptChanges,
  bridgeRecordLocation,
  readBridgeRecord,
  safeBridgeStructuralOperations,
  type BridgeCanonical,
  type KnowledgeInstructionBridgePlan,
} from "./instruction-bridge-plan.js";
import {
  parseInstructionBridgeRecord,
  type InstructionBridgeProfile,
} from "./instruction-bridge-record.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";
import type { ConceptRegistryReading } from "./concept-registry-reading.js";
import {
  RepositoryKnowledgeError,
  type KnowledgeFileOperation,
  type RepositoryKnowledgePolicy,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
} from "./types.js";

/**
 * Whether Git ignores the untracked `path`, present or not: a file Lervo would only now create has
 * no entry in the status the scan reads (ADR-0433). A tracked path is never ignored. Outside a work
 * tree nothing is ignored, as in the scan; an answer cut at its limit is a failure, not a "no".
 */
export async function gitIgnoresBridgeTarget(root: string, path: string): Promise<boolean> {
  try {
    await gitIgnoreObservation(root, ["check-ignore", "--quiet", "--", path]);
    return true;
  } catch (error) {
    if ((error as { killed?: boolean }).killed === true) throw error;
    return false;
  }
}

/** The removal of Lervo's own record, or `null` when the repository holds none. */
async function recordRemoval(
  root: string,
  path: string,
  bridgeId: string,
): Promise<KnowledgeFileOperation | null> {
  const record = await readBridgeRecord(root, path);
  if (record === null) return null;
  if (parseInstructionBridgeRecord(record)?.bridgeId !== bridgeId)
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The existing instruction bridge record does not satisfy the profile contract.",
    );
  return {
    path,
    action: "delete",
    ownership: "lervo_generated",
    mediaType: "application/yaml",
    expectedCurrentHash: sha256(record),
    desiredHash: sha256("lervo:absent\n"),
  };
}

/**
 * Current when the repository holds no record. Otherwise the record goes, with the generated
 * knowledge that named the target. The ignored file itself is never read or changed.
 */
export async function planForIgnoredBridgeTarget(input: {
  root: string;
  policy: RepositoryKnowledgePolicy;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  documentFacts: DocumentTextFactsReader | undefined;
  registry: ConceptRegistryReading;
  profile: InstructionBridgeProfile;
  canonical: BridgeCanonical;
}): Promise<KnowledgeInstructionBridgePlan> {
  const { root, policy, scan, registry, profile, canonical } = input;
  const { bridgeId, bridgeRecordPath } = bridgeRecordLocation(scan.projectId, profile);
  const removal = await recordRemoval(root, bridgeRecordPath, bridgeId);
  const structuralOperations =
    removal === null
      ? []
      : safeBridgeStructuralOperations(
          await createKnowledgeMigrationPlanForScan({
            repositoryRoot: root,
            scan,
            documentFacts: input.documentFacts,
            mode: "refresh",
            heldOutputPaths: heldConceptFiles(
              await heldConceptRegistryItems(root, registry.concepts),
            ),
          }),
        );
  const operations = removal === null ? [] : [...structuralOperations, removal];
  const concepts = await bridgeConceptChanges(root, registry, structuralOperations);
  const operationId = stableId("kinstop", {
    projectId: scan.projectId,
    profile,
    canonicalHash: canonical.contentHash,
    target: "git_ignored",
  });
  const operationBindings = operations.map(({ content: _content, ...operation }) => operation);
  const approvalHash = sha256(
    canonicalJson({
      operationId,
      action: "remove_ignored_instruction_bridge",
      profile,
      bridgeId,
      operations: operationBindings,
    }),
  );
  const policyHash = sha256(canonicalJson(policy));
  await authorizeCurrentRepositoryDocumentLayout({ repositoryRoot: root, operations });
  return {
    schemaVersion: 1,
    planId: stableId("kbridgeplan", {
      projectId: scan.projectId,
      sourceSnapshotId: scan.snapshotId,
      policyHash,
      registryDigest: concepts.registryDigest,
      afterRegistryDigest: concepts.afterRegistryDigest,
      operationId,
      approvalHash,
      operations: operationBindings,
    }),
    operationId,
    approvalHash,
    status: removal === null ? "current" : "ready",
    projectId: scan.projectId,
    repositoryRoot: root,
    sourceSnapshotId: scan.snapshotId,
    afterSourceSnapshotId: scan.snapshotId,
    policyHash,
    coverage: scan.inventoryCoverage,
    ...concepts,
    profile,
    canonical: {
      path: profile.canonicalPath,
      contentHash: canonical.contentHash,
      byteCount: canonical.byteCount,
    },
    target: {
      path: profile.targetPath,
      action: "unchanged",
      beforeHash: null,
      afterHash: null,
      beforeByteCount: null,
      afterByteCount: null,
      classification: "git_ignored",
      managedContentHash: null,
    },
    bridgeId,
    bridgeRecordPath,
    deprecatedConceptIds: [],
    operations,
  };
}
