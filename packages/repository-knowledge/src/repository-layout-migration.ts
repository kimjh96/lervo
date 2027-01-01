import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { loadDecisionTaxonomy, type DecisionTaxonomy } from "@lervo/project";

import {
  createKnowledgeMigrationPlanForScan,
  scanCompleteConfiguredRepositoryKnowledge,
} from "./compiler.js";
import { recordedGeneratedKnowledgePaths } from "./recorded-generations.js";
import {
  conceptRegistryDigest,
  heldConceptRegistryItems,
  heldConceptFiles,
  type HeldConceptRegistryItem,
} from "./concept-registry-holds.js";
import type { DocumentDerivations } from "./document-derivations.js";
import type { DocumentTextFactsReader, PreparedScanWithFacts } from "./document-text-facts.js";
import type { ConceptRegistryReading } from "./concept-registry-reading.js";
import type { ConceptSidecarCache } from "./concept-sidecar-cache.js";
import { planDecisionTaxonomyRefresh } from "./decision-taxonomy-refresh.js";
import { authorizeCurrentRepositoryDocumentLayout } from "./document-layout-enforcement.js";
import type { DocumentRouteResolutionContext } from "./document-route-resolution.js";
import { sha256 } from "./integrity.js";
import { accountRepositoryLayoutCandidates } from "./repository-layout-accounting.js";
import { assembleRepositoryLayoutPlan } from "./repository-layout-plan-assembly.js";
import {
  heldConceptPlanItem,
  repositoryLayoutHeldSources,
} from "./repository-layout-registry-holds.js";
import { classifyRepositoryLayoutCandidates } from "./repository-layout-candidates.js";
import { holdRepositoryLayoutMovesOverCapacity } from "./repository-layout-capacity.js";
import { INSTRUCTION_ENTRYPOINT_PATH } from "./recorded-entrypoints.js";
import {
  inspectRepositoryLayoutDestinations,
  repositoryPathExists,
} from "./repository-layout-destinations.js";
import { planRepositoryLayoutDocumentMoves } from "./repository-layout-document-moves.js";
import {
  planInstructionBridgeRecordOperations,
  planRepositoryInstructionRouteRefresh,
} from "./repository-layout-instruction-surfaces.js";
import {
  normalizationOwnershipUpgradeOperations,
  planRepositoryLayoutMachineMoves,
} from "./repository-layout-machine-artifacts.js";
import type {
  RepositoryLayoutHeldRegistryItem,
  RepositoryLayoutMigrationPlan,
  RepositoryLayoutMove,
  RepositoryLayoutUserUpdate,
} from "./repository-layout-plan.js";
import {
  planRepositoryLayoutReferenceRewrites,
  repositoryLayoutReferenceUpdates,
} from "./repository-layout-references.js";
import { planRepositoryLayoutReferenceUpdates } from "./repository-layout-user-updates.js";
import { loadStoredConcepts } from "./store-reader.js";
import {
  type KnowledgeFileOperation,
  type KnowledgeMigrationPlan,
  type RepositoryKnowledgePolicy,
  type RepositoryKnowledgeScan,
  type RepositoryKnowledgeScanOptions,
  type RepositorySourceUnitIdentity,
} from "./types.js";
import { ownerRulesInStore } from "./owner-rule-home.js";

export {
  serializableRepositoryLayoutMigrationPlan,
  type RepositoryLayoutHeldRegistryItem,
  type RepositoryLayoutMachineMove,
  type RepositoryLayoutMigrationPlan,
  type RepositoryLayoutMove,
  type RepositoryLayoutReferenceUpdate,
  type RepositoryLayoutUserUpdate,
} from "./repository-layout-plan.js";

type RepositoryLayoutPlanRequest = Parameters<typeof createRepositoryLayoutMigrationPlan>[0];

/**
 * The scan, taxonomy, and registries one plan reads. A concept file that cannot be read safely is
 * held by name, never a failure of the whole plan (owner rule rule_71ba2fb3).
 */
async function loadRepositoryLayoutInputs(root: string, input: RepositoryLayoutPlanRequest) {
  const taxonomyPath = resolve(root, ".lervo/knowledge/document-layout.yaml");
  const taxonomySource = await readFile(taxonomyPath, "utf8");
  const [{ policy, scan }, storedConcepts, generatedPaths, taxonomy] = await Promise.all([
    scanCompleteConfiguredRepositoryKnowledge(root, {
      ...(input.supplementalSources === undefined
        ? {}
        : { supplementalSources: input.supplementalSources }),
      ...(input.preparedScan === undefined ? {} : { preparedScan: input.preparedScan }),
    }),
    input.preparedConcepts?.concepts ?? loadStoredConcepts(root, input.conceptCache),
    input.generatedPaths ?? recordedGeneratedKnowledgePaths(root),
    loadDecisionTaxonomy(root),
  ]);
  const heldConcepts = await heldConceptRegistryItems(root, storedConcepts);
  return { taxonomySource, policy, scan, storedConcepts, heldConcepts, generatedPaths, taxonomy };
}

/**
 * Registry upgrades and the structural recompilation of the post-migration scan. A plan that
 * changes no scanned source and no registry skips recompilation.
 */
async function planStructuralRefresh(input: {
  root: string;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  virtualScan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  taxonomySource: string;
  taxonomy: DecisionTaxonomy;
  moves: RepositoryLayoutMove[];
  userUpdates: RepositoryLayoutUserUpdate[];
  heldConcepts: ReadonlyArray<HeldConceptRegistryItem>;
  derivations: DocumentDerivations | undefined;
  documentFacts: DocumentTextFactsReader | undefined;
}): Promise<{
  normalizationOwnershipOperations: KnowledgeFileOperation[];
  normalizationOwnershipHeld: RepositoryLayoutHeldRegistryItem[];
  taxonomyUpgradeOperation: KnowledgeFileOperation[];
  structural: KnowledgeMigrationPlan | null;
}> {
  const ownership = await normalizationOwnershipUpgradeOperations(input.root);
  const normalizationOwnershipOperations = ownership.operations;
  const scannedPaths = new Set(input.scan.sources.map((source) => source.path));
  const taxonomyUpgradeOperation = planDecisionTaxonomyRefresh({
    taxonomySource: input.taxonomySource,
    taxonomy: input.taxonomy,
    pathExists: (path) => scannedPaths.has(path),
    placedPaths: new Set(input.moves.map((move) => move.toPath)),
  });
  const structural =
    input.moves.length === 0 &&
    input.userUpdates.length === 0 &&
    normalizationOwnershipOperations.length === 0 &&
    taxonomyUpgradeOperation.length === 0
      ? null
      : await createKnowledgeMigrationPlanForScan({
          repositoryRoot: input.root,
          scan: input.virtualScan,
          mode: "migrate",
          heldOutputPaths: heldConceptFiles(input.heldConcepts),
          derivations: input.derivations,
          documentFacts: input.documentFacts,
        });
  return {
    normalizationOwnershipOperations,
    normalizationOwnershipHeld: ownership.held,
    taxonomyUpgradeOperation,
    structural,
  };
}

/**
 * Each classified candidate's outcome: executable, deferred for its destination, its capacity, or
 * its held concept file, with the destination blockers and capacity findings.
 */
async function planRepositoryLayoutCandidateOutcomes(input: {
  root: string;
  request: RepositoryLayoutPlanRequest;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  policy: RepositoryKnowledgePolicy;
  taxonomy: DecisionTaxonomy;
  generatedPaths: ReadonlySet<string>;
  heldConcepts: ReadonlyArray<HeldConceptRegistryItem>;
}) {
  const { root, scan, policy, taxonomy, generatedPaths, heldConcepts } = input;
  const classified = await classifyRepositoryLayoutCandidates({
    root,
    scan,
    taxonomy,
    ...(input.request.documentRouteContext === undefined
      ? {}
      : { documentRouteContext: input.request.documentRouteContext }),
  });
  const { blockers, blockedDestinations } = await inspectRepositoryLayoutDestinations({
    root,
    scan,
    policy,
    taxonomy,
    generatedPaths,
    classified,
  });
  // Blocked candidates remain represented by their blockers but must never be
  // projected into the virtual post-migration scan. In particular, two source
  // documents that select the same destination would otherwise make the
  // second projection throw instead of returning a reviewable blocked plan.
  const capacity = holdRepositoryLayoutMovesOverCapacity({
    scan,
    taxonomy,
    candidates: classified.candidates.filter((item) => !blockedDestinations.has(item.toPath)),
  });
  const heldSources = repositoryLayoutHeldSources(heldConcepts, classified, scan.projectId);
  const { executableCandidates, deferredDocuments } = accountRepositoryLayoutCandidates({
    classified,
    blockedDestinations,
    heldDestinations: capacity.heldDestinations,
    heldSources,
  });
  return { classified, blockers, capacity, executableCandidates, deferredDocuments };
}

export async function createRepositoryLayoutMigrationPlan(
  input: {
    repositoryRoot: string;
    supplementalSources?: RepositoryKnowledgeScanOptions["supplementalSources"];
    documentRouteContext?: DocumentRouteResolutionContext;
    /** ADR-0601: a long-lived reader reuses concept decoding across plans; bytes are always read. */
    conceptCache?: ConceptSidecarCache;
    /** The concept registry as the caller just read it; without it the plan reads every file. */
    preparedConcepts?: ConceptRegistryReading | undefined;
    /** The paths Lervo's generations record, as the caller just read them; else they are read. */
    generatedPaths?: ReadonlySet<string> | undefined;
    derivations?: DocumentDerivations | undefined;
  } & PreparedScanWithFacts,
): Promise<RepositoryLayoutMigrationPlan> {
  const root = resolve(input.repositoryRoot);
  const { taxonomySource, policy, scan, storedConcepts, heldConcepts, generatedPaths, taxonomy } =
    await loadRepositoryLayoutInputs(root, input);
  const { classified, blockers, capacity, executableCandidates, deferredDocuments } =
    await planRepositoryLayoutCandidateOutcomes({
      root,
      request: input,
      scan,
      policy,
      taxonomy,
      generatedPaths,
      heldConcepts,
    });
  const rewrites = await planRepositoryLayoutReferenceRewrites({
    root,
    scan,
    taxonomy,
    generatedPaths,
    movePaths: executableCandidates.map(({ source, toPath }) => ({
      fromPath: source.path,
      toPath,
    })),
  });
  const { movedContentChanges } = rewrites;
  const { referenceChanges, managedAgentRouteOperation } = planRepositoryInstructionRouteRefresh({
    scan,
    generatedPaths,
    executableCandidates,
    referenceChanges: rewrites.referenceChanges,
    rulesInStore: await ownerRulesInStore(root, policy),
    entrypointPresent: await repositoryPathExists(resolve(root, INSTRUCTION_ENTRYPOINT_PATH)),
  });
  const registryDigest = (
    await conceptRegistryDigest(root, storedConcepts, input.preparedConcepts?.contentHashes)
  ).digest;
  const { virtualScan, moves, lineageOperations, moveOperations } =
    planRepositoryLayoutDocumentMoves({
      scan,
      storedConcepts,
      executableCandidates,
      movedContentChanges,
      referenceChanges,
      managedAgentRouteOperation,
    });
  const { referenceOperations, userUpdates } = planRepositoryLayoutReferenceUpdates({
    projectId: scan.projectId,
    referenceChanges,
    documentMoveCount: moves.length,
  });
  const {
    normalizationOwnershipOperations,
    normalizationOwnershipHeld,
    taxonomyUpgradeOperation,
    structural,
  } = await planStructuralRefresh({
    root,
    scan,
    virtualScan,
    taxonomySource,
    taxonomy,
    moves,
    userUpdates,
    heldConcepts,
    derivations: input.derivations,
    documentFacts: input.documentFacts,
  });
  // The recompile leaves each held concept file alone (ADR-0713).
  const structuralOperations = structural?.operations ?? [];
  if (structuralOperations.some((operation) => operation.action === "conflict"))
    blockers.push({ code: "destination_exists", pathDigest: sha256("structural-output-conflict") });
  const bridgeOperations = await planInstructionBridgeRecordOperations({
    root,
    ...(input.supplementalSources === undefined
      ? {}
      : { supplementalSources: input.supplementalSources }),
    preparedScan: input.preparedScan,
    documentFacts: input.documentFacts,
    referenceChanges,
    managedAgentRouteOperation,
  });
  const machine = await planRepositoryLayoutMachineMoves(
    root,
    new Set(structuralOperations.map((operation) => operation.path)),
  );
  blockers.push(...machine.blockers);
  const operations: RepositoryLayoutMigrationPlan["operations"] = [
    ...taxonomyUpgradeOperation,
    ...normalizationOwnershipOperations,
    ...structuralOperations,
    ...(managedAgentRouteOperation === null ? [] : [managedAgentRouteOperation]),
    ...referenceOperations,
    ...bridgeOperations,
    ...lineageOperations,
    ...moveOperations,
    ...machine.machineMoveOperations,
  ];
  const plan = assembleRepositoryLayoutPlan({
    root,
    request: input,
    scan,
    virtualScan,
    policy,
    taxonomy,
    classified,
    deferredDocuments,
    capacityFindings: capacity.findings,
    registryDigest,
    moves,
    userUpdates,
    machineMoves: machine.machineMoves,
    referenceOperations,
    referenceUpdates: repositoryLayoutReferenceUpdates({
      referenceChanges,
      movedContentChanges,
      executableCandidates,
    }),
    managedAgentRouteOperation,
    taxonomyUpgradeOperation,
    normalizationOwnershipOperations,
    heldRegistryItems: [
      ...heldConcepts.map(heldConceptPlanItem),
      ...machine.held,
      ...normalizationOwnershipHeld,
    ],
    blockers,
    operations,
  });
  if (blockers.length === 0)
    await authorizeCurrentRepositoryDocumentLayout({
      repositoryRoot: root,
      operations,
      ...(input.preparedScan === undefined ? {} : { preparedScan: input.preparedScan }),
    });
  return plan;
}
