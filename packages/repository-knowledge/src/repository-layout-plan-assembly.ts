// The pure assembly of one repository layout plan from its planned phases: its status, its
// coverage, and the content-bound plan ID. Planning reads and decides; this only combines.
import type { DecisionTaxonomy } from "@lervo/project";

import type { DocumentRouteResolutionContext } from "./document-route-resolution.js";
import type { DurableKnowledgeUserFileOperation } from "./durable-apply.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";
import type { RepositoryLayoutCandidates } from "./repository-layout-candidates.js";
import type { RepositoryLayoutCapacityFinding } from "./repository-layout-capacity.js";
import {
  withoutContent,
  type RepositoryLayoutHeldRegistryItem,
  type RepositoryLayoutMachineMove,
  type RepositoryLayoutMigrationPlan,
  type RepositoryLayoutMove,
  type RepositoryLayoutReferenceUpdate,
  type RepositoryLayoutUserUpdate,
} from "./repository-layout-plan.js";
import type {
  KnowledgeFileOperation,
  RepositoryKnowledgePolicy,
  RepositoryKnowledgeScan,
} from "./types.js";

/** Assembles the plan from its phases and derives its status and content-bound plan ID. */
export function assembleRepositoryLayoutPlan(input: {
  root: string;
  request: { documentRouteContext?: DocumentRouteResolutionContext };
  scan: RepositoryKnowledgeScan;
  virtualScan: RepositoryKnowledgeScan;
  policy: RepositoryKnowledgePolicy;
  taxonomy: DecisionTaxonomy;
  classified: RepositoryLayoutCandidates;
  deferredDocuments: RepositoryLayoutMigrationPlan["deferredDocuments"];
  capacityFindings: RepositoryLayoutCapacityFinding[];
  registryDigest: string;
  moves: RepositoryLayoutMove[];
  userUpdates: RepositoryLayoutUserUpdate[];
  machineMoves: RepositoryLayoutMachineMove[];
  referenceOperations: DurableKnowledgeUserFileOperation[];
  referenceUpdates: RepositoryLayoutReferenceUpdate[];
  managedAgentRouteOperation: KnowledgeFileOperation | null;
  taxonomyUpgradeOperation: KnowledgeFileOperation[];
  normalizationOwnershipOperations: KnowledgeFileOperation[];
  publicationIgnoreOperation: KnowledgeFileOperation | null;
  heldRegistryItems: RepositoryLayoutHeldRegistryItem[];
  blockers: RepositoryLayoutMigrationPlan["blockers"];
  operations: RepositoryLayoutMigrationPlan["operations"];
}): RepositoryLayoutMigrationPlan {
  const { scan, virtualScan, taxonomy, classified, deferredDocuments, blockers } = input;
  const { moves, userUpdates, machineMoves, operations, heldRegistryItems } = input;
  // Only a plan that holds something names the list, so a plan holding nothing keeps its ID.
  const held = heldRegistryItems.length === 0 ? {} : { heldRegistryItems };
  const documentRouteContext = input.request.documentRouteContext;
  const taxonomyHash = sha256(canonicalJson(taxonomy));
  const policyHash = sha256(canonicalJson({ knowledge: input.policy, decisionTaxonomy: taxonomy }));
  const status =
    blockers.length > 0
      ? "blocked"
      : moves.length > 0 || userUpdates.length > 0
        ? "review_required"
        : machineMoves.length > 0 ||
            input.managedAgentRouteOperation !== null ||
            input.taxonomyUpgradeOperation.length > 0 ||
            input.normalizationOwnershipOperations.length > 0 ||
            input.publicationIgnoreOperation !== null
          ? "ready"
          : "current";
  const materials = {
    projectId: scan.projectId,
    sourceSnapshotId: scan.snapshotId,
    afterSourceSnapshotId: virtualScan.snapshotId,
    policyHash,
    taxonomyHash,
    registryDigest: input.registryDigest,
    moves,
    userUpdates,
    machineMoves,
    referenceUpdates: input.referenceOperations.map(withoutContent),
    operations: operations.map(withoutContent),
    blockers,
    ...(documentRouteContext === undefined ? {} : { documentRouteContext }),
    deferredDocuments,
    deferredDocumentCount: deferredDocuments.length,
    retainedDocuments: classified.retainedDocuments,
    retainedDocumentCount: classified.retainedDocumentCount,
    semanticClassificationIds: [...classified.liveClassificationIds].sort(),
    ...held,
  };
  return {
    schemaVersion: 1,
    planKind: "repository_layout",
    planId: stableId("klayout", materials),
    status,
    projectId: scan.projectId,
    repositoryRoot: input.root,
    sourceSnapshotId: scan.snapshotId,
    afterSourceSnapshotId: virtualScan.snapshotId,
    policyHash,
    taxonomyHash,
    coverage: {
      ...scan.inventoryCoverage,
      complete:
        scan.inventoryCoverage.complete &&
        deferredDocuments.length === 0 &&
        heldRegistryItems.length === 0,
    },
    registryDigest: input.registryDigest,
    moves,
    userUpdates,
    machineMoves,
    referenceUpdates: input.referenceUpdates,
    ...(documentRouteContext === undefined ? {} : { documentRouteContext }),
    deferredDocuments,
    deferredDocumentCount: deferredDocuments.length,
    retainedDocuments: classified.retainedDocuments,
    retainedDocumentCount: classified.retainedDocumentCount,
    semanticClassificationIds: [...classified.liveClassificationIds].sort(),
    layoutCapacity: input.capacityFindings,
    ...held,
    blockers,
    operations,
  };
}
