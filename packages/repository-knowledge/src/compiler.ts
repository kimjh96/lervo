import { assertCompleteRepositoryKnowledgeScan } from "./scan-coverage.js";
import { lstat, readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import { loadProjectManifest } from "@lervo/project";

import { canonicalJson, sha256, stableId } from "./integrity.js";
import { analyzeRepositoryKnowledgeImpact } from "./impact.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { scanRepositoryKnowledge } from "./scanner.js";
import {
  currentKnowledgeProjectionOutputs,
  legacyKnowledgeProjectionDeleteOperations,
} from "./state-projections.js";
import type {
  KnowledgeFileOperation,
  KnowledgeMigrationPlan,
  RepositoryKnowledgeScan,
  RepositoryKnowledgeScanOptions,
  RepositoryKnowledgePreparedScanOptions,
  RepositorySourceUnit,
  RepositorySourceUnitIdentity,
} from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";
import type { DocumentDerivations } from "./document-derivations.js";
import { type DocumentTextFactsReader, type PreparedScanWithFacts } from "./document-text-facts.js";
import {
  assertNoKnowledgeMaterializationTransaction,
  type EnclosingKnowledgeTransaction,
} from "./materialization-owner.js";
import { summarizeRepositoryAgentArtifacts } from "./agent-artifact-summary.js";
import { repositoryKnowledgePublicationSnapshotId } from "./publication-snapshot.js";
import { archiveScopes } from "./historical-documents.js";
import { summarizeIncrementalReconciliation } from "./incremental-reconciliation.js";
import { loadDocumentLayoutContract } from "./document-layout-contract.js";
import { publicationIgnoreOutput } from "./projection-ignore.js";
import {
  generationManifestPaths,
  recordedGenerations,
  type GenerationManifest,
} from "./recorded-generations.js";
import { scanWithoutEvidence } from "./scan-without-evidence.js";
import {
  isRebuildableStructuralProjectionPath,
  structuralManifestPath,
  structuralProjectionLayoutVersion,
} from "./structural-projection.js";
import { isRegeneratableStructuralPublication } from "./structural-publication-ownership.js";

import { desiredOutputs, type DesiredOutput } from "./structural-outputs.js";

async function inspectOperation(input: {
  root: string;
  output: DesiredOutput;
  previousHashes: Map<string, Set<string>>;
  repairMode: KnowledgeMigrationPlan["repairMode"];
  publicationRoot: string;
}): Promise<KnowledgeFileOperation> {
  const desired = {
    path: input.output.path,
    mediaType: input.output.mediaType,
    content: input.output.content,
    desiredHash: input.output.contentHash,
  };
  const absolute = resolve(input.root, input.output.path);
  const fromRoot = relative(input.root, absolute);
  if (fromRoot.startsWith(`..${sep}`) || fromRoot === "..") {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      `Output path escapes the repository: ${input.output.path}`,
    );
  }
  try {
    const stats = await lstat(absolute);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      return {
        ...desired,
        action: "conflict",
        ownership: "lervo_generated",
        reason: "target_is_not_regular_file",
      };
    }
    const current = await readFile(absolute);
    const currentHash = sha256(current);
    if (currentHash === input.output.contentHash) {
      return {
        ...desired,
        action: "unchanged",
        ownership: "lervo_generated",
        expectedCurrentHash: currentHash,
      };
    }
    if (
      input.previousHashes.get(input.output.path)?.has(currentHash) === true ||
      isRebuildableStructuralProjectionPath(input.output.path) ||
      input.output.path.startsWith(".lervo/state/knowledge/")
    ) {
      return {
        ...desired,
        action: "update",
        ownership: "lervo_generated",
        expectedCurrentHash: currentHash,
        replacesLervoBytes: true,
      };
    }
    if (
      isRegeneratableStructuralPublication({
        path: input.output.path,
        publicationRoot: input.publicationRoot,
        currentContent: current,
        desiredContent: input.output.content,
      })
    ) {
      return {
        ...desired,
        action: "update",
        ownership: "lervo_generated",
        expectedCurrentHash: currentHash,
        reason: "regenerate_edited_generated_publication",
      };
    }
    if (
      input.repairMode === "replace_unrecorded_structural_records" &&
      /^\.lervo\/knowledge\/(?:bundles|concepts)\/[a-f0-9]{2}\/(?:bundle|concept)_[a-f0-9]{24}\.yaml$/u.test(
        input.output.path,
      )
    ) {
      return {
        ...desired,
        action: "update",
        ownership: "lervo_generated",
        expectedCurrentHash: currentHash,
        reason: "repair_unrecorded_structural_record",
      };
    }
    return {
      ...desired,
      action: "conflict",
      ownership: "lervo_generated",
      expectedCurrentHash: currentHash,
      reason: "existing_bytes_are_not_a_recorded_lervo_generation",
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...desired, action: "create", ownership: "lervo_generated" };
    }
    throw error;
  }
}

async function inspectDeleteOperation(input: {
  root: string;
  path: string;
  previousHashes: Map<string, Set<string>>;
}): Promise<KnowledgeFileOperation | null> {
  const absolute = resolve(input.root, input.path);
  const fromRoot = relative(input.root, absolute);
  if (fromRoot.startsWith(`..${sep}`) || fromRoot === "..") {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      `Delete path escapes the repository: ${input.path}`,
    );
  }
  try {
    const stats = await lstat(absolute);
    if (!stats.isFile() || stats.isSymbolicLink()) return null;
    const currentHash = sha256(await readFile(absolute));
    if (input.previousHashes.get(input.path)?.has(currentHash) !== true) return null;
    return {
      path: input.path,
      action: "delete",
      ownership: "lervo_generated",
      mediaType: input.path.endsWith(".md")
        ? "text/markdown"
        : input.path.endsWith(".yaml")
          ? "application/yaml"
          : input.path.endsWith("/.gitignore")
            ? "text/plain"
            : "application/json",
      expectedCurrentHash: currentHash,
      desiredHash: sha256("lervo:absent\n"),
      replacesLervoBytes: true,
      reason: "no_longer_generated",
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function createKnowledgeMigrationPlan(
  input: {
    repositoryRoot: string;
    mode?: "migrate" | "refresh";
    repairMode?: KnowledgeMigrationPlan["repairMode"];
    reconciliationMode?: KnowledgeMigrationPlan["reconciliation"]["strategy"];
    supplementalSources?: RepositoryKnowledgeScanOptions["supplementalSources"];
    derivations?: DocumentDerivations | undefined;
  } & PreparedScanWithFacts,
): Promise<KnowledgeMigrationPlan> {
  const root = resolve(input.repositoryRoot);
  const { manifest, policy, scan, previous } = await configuredRepositoryKnowledgeScan(root, {
    ...(input.supplementalSources === undefined
      ? {}
      : { supplementalSources: input.supplementalSources }),
    ...(input.preparedScan === undefined ? {} : { preparedScan: input.preparedScan }),
  });
  return buildKnowledgeMigrationPlan({
    root,
    manifest,
    policy,
    scan,
    previous,
    mode: input.mode ?? "migrate",
    repairMode: input.repairMode ?? "none",
    reconciliationMode: input.reconciliationMode ?? "full",
    derivations: input.derivations,
    documentFacts: input.documentFacts,
  });
}

/** Deletes the generated files and manifests of an earlier plan that this one no longer writes. */
async function staleGeneratedOperations(
  root: string,
  previous: Awaited<ReturnType<typeof recordedGenerations>>,
  desiredPaths: ReadonlySet<string>,
): Promise<KnowledgeFileOperation[]> {
  const stale = [
    ...[...previous.structuralPaths].filter((path) => !desiredPaths.has(path)),
    ...[...previous.structuralManifestPaths].filter((path) => path !== structuralManifestPath),
  ];
  const operations = await Promise.all(
    stale.map((path) => inspectDeleteOperation({ root, path, previousHashes: previous.hashes })),
  );
  return operations.filter((operation) => operation !== null);
}

async function buildKnowledgeMigrationPlan(input: {
  root: string;
  manifest: Awaited<ReturnType<typeof loadProjectManifest>>;
  policy: Awaited<ReturnType<typeof loadRepositoryKnowledgePolicy>>;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  previous: Awaited<ReturnType<typeof recordedGenerations>>;
  mode: "migrate" | "refresh";
  repairMode: KnowledgeMigrationPlan["repairMode"];
  reconciliationMode: KnowledgeMigrationPlan["reconciliation"]["strategy"];
  /** ADR-0713: held registry files this plan neither reads, writes, deletes, nor re-records. */
  heldOutputPaths?: ReadonlySet<string>;
  derivations: DocumentDerivations | undefined;
  documentFacts: DocumentTextFactsReader | undefined;
}): Promise<KnowledgeMigrationPlan> {
  const { root, manifest, policy, previous } = input;
  const scan = scanWithoutEvidence(input.scan);
  const held = input.heldOutputPaths ?? new Set<string>();
  assertCompleteRepositoryKnowledgeScan(root, scan);
  const layout = await loadDocumentLayoutContract(root);
  const compilation = desiredOutputs({
    scan,
    projectName: manifest.name,
    generatedPaths: previous.structuralPaths,
    publicationRoot: policy.publicationRoot,
    publication: policy.publication,
    archiveScopes: archiveScopes(layout.taxonomy),
    rulesInStore: policy.knowledge?.authority === "store",
    derivations: input.derivations,
    documentFacts: input.documentFacts,
  });
  const impact = await analyzeRepositoryKnowledgeImpact({ repositoryRoot: root, scan });
  const reconciliation = await summarizeIncrementalReconciliation({
    repositoryRoot: root,
    scan,
    strategy: input.reconciliationMode,
  });
  const publicationIgnore = await publicationIgnoreOutput({
    root,
    publicationRoot: policy.publicationRoot,
    outputPaths: compilation.outputs.map((output) => output.path),
  });
  const structuralOutputs: DesiredOutput[] = [
    ...compilation.outputs,
    ...(publicationIgnore === null
      ? []
      : [{ ...publicationIgnore, contentHash: sha256(publicationIgnore.content) }]),
    ...currentKnowledgeProjectionOutputs(scan, impact),
  ].filter((output) => !held.has(output.path));
  // A held output keeps the hash the current manifest records for it: Lervo wrote nothing new.
  const generationOutputs: Array<Pick<DesiredOutput, "path" | "contentHash">> = [
    ...structuralOutputs,
    ...[...held].flatMap((path) => {
      const contentHash = previous.currentStructuralOutputs.get(path);
      return contentHash === undefined ? [] : [{ path, contentHash }];
    }),
  ].sort((left, right) => left.path.localeCompare(right.path));
  const publicationSnapshotId = repositoryKnowledgePublicationSnapshotId(scan);
  const generationId = stableId("gen", {
    projectId: manifest.projectId,
    sourceSnapshotId: publicationSnapshotId,
    outputs: generationOutputs.map(({ path, contentHash }) => ({ path, contentHash })),
    compiler: "lervo.structural@2",
  });
  const generationManifest: GenerationManifest = {
    schemaVersion: structuralProjectionLayoutVersion,
    generationId,
    projectId: manifest.projectId,
    sourceSnapshotId: publicationSnapshotId,
    compiler: { id: "lervo.structural", version: "2", capability: "bounded_read_only_no_tools" },
    outputs: generationOutputs.map(({ path, contentHash }) => ({ path, contentHash })),
  };
  const manifestContent = `${JSON.stringify(generationManifest, null, 2)}\n`;
  const allOutputs: DesiredOutput[] = [
    ...structuralOutputs,
    {
      path: structuralManifestPath,
      mediaType: "application/json",
      content: manifestContent,
      contentHash: sha256(manifestContent),
    },
  ];
  const desiredPaths = new Set([...generationOutputs.map((output) => output.path), ...held]);
  const staleOperations = await staleGeneratedOperations(root, previous, desiredPaths);
  const derivedStateOperations = await legacyKnowledgeProjectionDeleteOperations(root);
  const blockers = layout.blockers;
  const operations = [
    ...(await Promise.all(
      allOutputs.map((output) =>
        inspectOperation({
          root,
          output,
          previousHashes: previous.hashes,
          repairMode: input.repairMode,
          publicationRoot: policy.publicationRoot,
        }),
      ),
    )),
    ...staleOperations,
    ...derivedStateOperations,
  ];
  operations.sort((left, right) => left.path.localeCompare(right.path));
  const planMaterials = {
    projectId: manifest.projectId,
    sourceSnapshotId: scan.snapshotId,
    policyHash: sha256(canonicalJson(policy)),
    compiler: "lervo.structural@2",
    repairMode: input.repairMode,
    reconciliation,
    operations: operations.map((operation) =>
      operation.action === "delete"
        ? operation
        : (({ content: _content, ...value }) => value)(operation),
    ),
    blockers,
  };
  return {
    schemaVersion: 1,
    planId: stableId("kplan", planMaterials),
    projectId: manifest.projectId,
    repositoryRoot: root,
    status:
      blockers.length > 0 || operations.some((operation) => operation.action === "conflict")
        ? "blocked"
        : "ready",
    mode: input.mode,
    repairMode: input.repairMode,
    reconciliation,
    sourceSnapshotId: scan.snapshotId,
    policyHash: planMaterials.policyHash,
    compiler: { id: "lervo.structural", version: "2", capability: "bounded_read_only_no_tools" },
    coverage: scan.inventoryCoverage,
    impact: impact.summary,
    impactReportId: impact.reportId,
    operations,
    blockers,
    registeredUserDocuments: compilation.registeredUserDocuments,
    generatedConcepts: compilation.generatedConcepts,
    entrypoints: compilation.entrypoints,
    agentArtifacts: summarizeRepositoryAgentArtifacts(scan),
  };
}

export async function createKnowledgeMigrationPlanForScan(input: {
  repositoryRoot: string;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  mode?: "migrate" | "refresh";
  /** ADR-0713: held concept files the recompile leaves untouched and its manifest re-records. */
  heldOutputPaths?: ReadonlySet<string>;
  derivations?: DocumentDerivations | undefined;
  /** Where the facts of texts the scan left unread are; undefined says that it holds every text. */
  documentFacts: DocumentTextFactsReader | undefined;
}): Promise<KnowledgeMigrationPlan> {
  const root = resolve(input.repositoryRoot);
  await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: root });
  const [manifest, policy, previous] = await Promise.all([
    loadProjectManifest(root),
    loadRepositoryKnowledgePolicy(root),
    recordedGenerations(root),
  ]);
  if (manifest.projectId !== input.scan.projectId || policy.policyId !== input.scan.policyId) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      "The virtual knowledge scan project or policy differs from the current repository.",
    );
  }
  return buildKnowledgeMigrationPlan({
    root,
    manifest,
    policy,
    scan: input.scan,
    previous,
    mode: input.mode ?? "refresh",
    repairMode: "none",
    reconciliationMode: "full",
    derivations: input.derivations,
    documentFacts: input.documentFacts,
    ...(input.heldOutputPaths === undefined ? {} : { heldOutputPaths: input.heldOutputPaths }),
  });
}

/** What a prepared scan is checked against: the open project, its policy, and its manifests. */
async function configuredRepository(
  root: string,
  allowTransactionPlanId: string | EnclosingKnowledgeTransaction | undefined,
) {
  await assertNoKnowledgeMaterializationTransaction({
    repositoryRoot: root,
    ...(allowTransactionPlanId === undefined ? {} : { allowedPlanId: allowTransactionPlanId }),
  });
  const manifest = await loadProjectManifest(root);
  const policy = await loadRepositoryKnowledgePolicy(root);
  return { manifest, policy };
}

function assertScanOfRepository(
  { manifest, policy }: Awaited<ReturnType<typeof configuredRepository>>,
  scan: Pick<RepositoryKnowledgeScan, "projectId" | "policyId">,
): void {
  if (scan.projectId === manifest.projectId && scan.policyId === policy.policyId) return;
  throw new RepositoryKnowledgeError(
    "knowledge_plan_stale",
    "The prepared knowledge scan project or policy differs from the current repository.",
  );
}

async function configuredRepositoryKnowledgeScan<
  Unit extends RepositorySourceUnitIdentity = RepositorySourceUnit,
>(
  repositoryRoot: string,
  options: RepositoryKnowledgeScanOptions &
    RepositoryKnowledgePreparedScanOptions<Unit> & {
      allowTransactionPlanId?: string | EnclosingKnowledgeTransaction;
    } = {},
): Promise<{
  manifest: Awaited<ReturnType<typeof loadProjectManifest>>;
  policy: Awaited<ReturnType<typeof loadRepositoryKnowledgePolicy>>;
  scan: RepositoryKnowledgeScan<Unit | RepositorySourceUnit>;
  previous: Awaited<ReturnType<typeof recordedGenerations>>;
}> {
  const root = resolve(repositoryRoot);
  const repository = await configuredRepository(root, options.allowTransactionPlanId);
  const { manifest, policy } = repository;
  const previous = await recordedGenerations(root);
  const scan =
    options.preparedScan ??
    (await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId: manifest.projectId,
      policy,
      generatedPaths: previous.paths,
      ...(options.supplementalSources === undefined
        ? {}
        : { supplementalSources: options.supplementalSources }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    }));
  assertScanOfRepository(repository, scan);
  return { manifest, policy, scan, previous };
}

export async function scanConfiguredRepositoryKnowledge<
  Unit extends RepositorySourceUnitIdentity = RepositorySourceUnit,
>(
  repositoryRoot: string,
  options: RepositoryKnowledgeScanOptions &
    RepositoryKnowledgePreparedScanOptions<Unit> & {
      allowTransactionPlanId?: string | EnclosingKnowledgeTransaction;
    } = {},
): Promise<{
  manifest: Awaited<ReturnType<typeof loadProjectManifest>>;
  policy: Awaited<ReturnType<typeof loadRepositoryKnowledgePolicy>>;
  scan: RepositoryKnowledgeScan<Unit | RepositorySourceUnit>;
}> {
  const { preparedScan } = options;
  if (preparedScan === undefined) {
    const { manifest, policy, scan } = await configuredRepositoryKnowledgeScan(
      repositoryRoot,
      options,
    );
    return { manifest, policy, scan };
  }
  // The scan was already made without the generated files, so their manifests are only listed: one
  // names every generated file, and reading it costs the number of documents.
  const root = resolve(repositoryRoot);
  const repository = await configuredRepository(root, options.allowTransactionPlanId);
  await generationManifestPaths(root);
  assertScanOfRepository(repository, preparedScan);
  return { ...repository, scan: preparedScan };
}

/** Complete inventory for operations that certify or materialize repository currency. */
export async function scanCompleteConfiguredRepositoryKnowledge<
  Unit extends RepositorySourceUnitIdentity = RepositorySourceUnit,
>(
  repositoryRoot: string,
  options: Parameters<typeof scanConfiguredRepositoryKnowledge<Unit>>[1] = {},
): ReturnType<typeof scanConfiguredRepositoryKnowledge<Unit>> {
  const configured = await scanConfiguredRepositoryKnowledge(repositoryRoot, options);
  assertCompleteRepositoryKnowledgeScan(repositoryRoot, configured.scan);
  return configured;
}
