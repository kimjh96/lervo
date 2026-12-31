import { documentReferenceReader, type DocumentDerivations } from "./document-derivations.js";
import { heldTextFactsReader, type DocumentTextFactsReader } from "./document-text-facts.js";
import { lstat, readFile, readdir } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import { loadDecisionTaxonomy, loadProjectManifest } from "@lervo/project";
import { parseManagedMarkdownBlocks } from "@lervo/documents";
import { parse } from "yaml";
import { listKnowledgeArtifactPaths, shardedKnowledgeArtifactPath } from "./artifact-paths.js";
import { MAINTAINED_INSTRUCTION_BRIDGE } from "./instruction-bridge-record.js";
import { sha256, stableId } from "./integrity.js";
import { everyGeneratedOutputHolds, lintGeneratedOutputs } from "./generated-output-lint.js";
import { lintKnowledgeStoreMode } from "./knowledge-store-lint.js";
import {
  assertNoKnowledgeMaterializationTransaction,
  type EnclosingKnowledgeTransaction,
} from "./materialization-owner.js";
import {
  describeDocumentLayoutFinding,
  evaluateCurrentRepositoryDocumentLayout,
} from "./document-layout-enforcement.js";
import { inspectRepositoryDocumentRewriters } from "./document-rewriter-adapters.js";
import { gitDocumentStalenessPort } from "./document-staleness-git.js";
import type { JudgedStalenessGit } from "./kept-staleness-judgments.js";
import { withKeptGitHistory } from "./lint-git-history.js";
import { lintDocumentDrift, type DocumentStalenessLintMode } from "./document-drift-lint.js";
import type { LintRelationWeb } from "./document-unconnected-lint.js";
import type { EvidenceOutsideScan } from "./impact.js";
import {
  leavesOutRecordedGenerations,
  scanForLint,
  type LintPreparationCache,
} from "./lint-scan.js";
import { normalizationMayRewrite } from "./normalization-protected-paths.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { PreparationCacheStore } from "./preparation-cache-shards.js";
import { settlingStoppedPreparation } from "./stopped-preparation.js";
import { repositoryKnowledgePublicationSnapshotId } from "./publication-snapshot.js";
import { lintPublicationRootResidents } from "./publication-root-lint.js";
import {
  generatedKnowledgePaths,
  readSafePublication,
  safePublicationPath,
} from "./repository-publication-files.js";
import type { ConceptRegistryReading } from "./concept-registry-reading.js";
import { lintStoredKnowledge } from "./stored-knowledge-lint.js";
import { inspectGroupedDecisionPaths } from "./decision-layout.js";
import {
  inspectConfiguredDocumentNormalization,
  type DocumentNormalizationLifecycleInspection,
} from "./document-normalization.js";
import {
  legacyStructuralManifestPath,
  structuralBundleDirectory,
  structuralConceptDirectory,
  structuralManifestPath,
} from "./structural-projection.js";
import type {
  KnowledgeLintIssue,
  KnowledgeLintResult,
  RepositoryKnowledgePreparedScanOptions,
  RepositoryKnowledgeScan,
  RepositoryKnowledgeScanOptions,
  RepositorySourceUnitIdentity,
} from "./types.js";

async function lintSemanticManifests(root: string, issues: KnowledgeLintIssue[]): Promise<void> {
  const directoryPath = ".lervo/generated/semantic-manifests";
  let paths: string[];
  try {
    paths = await listKnowledgeArtifactPaths({
      root,
      directory: directoryPath,
      extension: "json",
      maximumFiles: 20_000,
    });
  } catch {
    return;
  }
  for (const path of paths) {
    let outputs: Array<{ path: string; contentHash: string }>;
    try {
      const value = JSON.parse(await readFile(resolve(root, path), "utf8")) as {
        kind?: unknown;
        outputs?: unknown;
      };
      if (
        value.kind !== "semantic" ||
        !Array.isArray(value.outputs) ||
        !value.outputs.every(
          (item) => typeof item?.path === "string" && typeof item.contentHash === "string",
        )
      )
        throw new Error();
      outputs = value.outputs;
    } catch {
      issues.push({
        code: "invalid_semantic_generation_manifest",
        severity: "error",
        path,
        message: "The semantic generation manifest is invalid.",
      });
      continue;
    }
    for (const output of outputs) {
      const target = safePublicationPath(root, output.path);
      try {
        if (target === null) throw new Error();
        const stats = await lstat(target);
        if (
          !stats.isFile() ||
          stats.isSymbolicLink() ||
          sha256(await readFile(target)) !== output.contentHash
        )
          throw new Error();
      } catch {
        issues.push({
          code: "semantic_generated_output_modified",
          severity: "error",
          path: output.path,
          message: "The output differs from the Lervo-owned bytes recorded by semantic generation.",
        });
      }
    }
  }
}

async function lintInstructionBridgeRecords(
  root: string,
  projectId: string,
  issues: KnowledgeLintIssue[],
): Promise<void> {
  const directoryPath = ".lervo/knowledge/instruction-bridges";
  let paths: string[];
  try {
    paths = await listKnowledgeArtifactPaths({
      root,
      directory: directoryPath,
      extension: "yaml",
      maximumFiles: 256,
    });
  } catch {
    issues.push({
      code: "invalid_instruction_bridge_record",
      severity: "error",
      path: directoryPath,
      message: "The instruction bridge registry cannot be read safely.",
    });
    return;
  }
  const ids = new Set<string>();
  for (const path of paths) {
    const name = path.split("/").at(-1)!;
    const recordBytes = await readSafePublication(root, path, 64 * 1024);
    if (recordBytes === null) {
      issues.push({
        code: "invalid_instruction_bridge_record",
        severity: "error",
        path,
        message: "The instruction bridge record cannot be read safely.",
      });
      continue;
    }
    let value: {
      schemaVersion: number;
      bridgeId: string;
      profile: { id: string; version: number; provider: string; discoveryContract: string };
      canonical: { path: string; contentHash: string };
      target: { path: string; contentHash: string; blockId: string; managedContentHash: string };
    };
    try {
      value = parse(new TextDecoder("utf-8", { fatal: true }).decode(recordBytes)) as typeof value;
      const expectedId = stableId("kbridge", {
        projectId,
        provider: MAINTAINED_INSTRUCTION_BRIDGE,
        canonicalPath: "AGENTS.md",
        targetPath: "CLAUDE.md",
      });
      if (
        value?.schemaVersion !== 1 ||
        value.bridgeId !== expectedId ||
        name !== `${expectedId}.yaml` ||
        ids.has(value.bridgeId) ||
        (path.split("/").length > 4 &&
          path !== shardedKnowledgeArtifactPath(directoryPath, value.bridgeId, "yaml")) ||
        value.profile?.id !== "claude_agents_import_v1" ||
        value.profile.version !== 1 ||
        value.profile.provider !== "claude" ||
        value.profile.discoveryContract !== "claude-code-memory-import" ||
        value.canonical?.path !== "AGENTS.md" ||
        value.target?.path !== "CLAUDE.md" ||
        value.target.blockId !== "provider_entry" ||
        !/^sha256:[a-f0-9]{64}$/.test(value.canonical.contentHash) ||
        !/^sha256:[a-f0-9]{64}$/.test(value.target.contentHash) ||
        !/^sha256:[a-f0-9]{64}$/.test(value.target.managedContentHash)
      )
        throw new Error("invalid record");
      ids.add(value.bridgeId);
    } catch {
      issues.push({
        code: "invalid_instruction_bridge_record",
        severity: "error",
        path,
        message: "The instruction bridge record does not satisfy its registered profile contract.",
      });
      continue;
    }
    const canonicalBytes = await readSafePublication(root, value.canonical.path, 1024 * 1024);
    const targetBytes = await readSafePublication(root, value.target.path, 1024 * 1024);
    if (
      canonicalBytes === null ||
      targetBytes === null ||
      sha256(canonicalBytes) !== value.canonical.contentHash ||
      sha256(targetBytes) !== value.target.contentHash
    ) {
      issues.push({
        code: "instruction_bridge_binding_stale",
        severity: "error",
        path,
        message:
          "The instruction bridge canonical or target byte binding differs from the current repository.",
      });
      continue;
    }
    const parsedTarget = parseManagedMarkdownBlocks(targetBytes);
    const block = parsedTarget.blocks.find((item) => item.blockId === value.target.blockId);
    if (
      parsedTarget.status !== "valid" ||
      block === undefined ||
      sha256(targetBytes.slice(block.contentRange.start, block.contentRange.end)) !==
        value.target.managedContentHash ||
      new TextDecoder().decode(
        targetBytes.slice(block.contentRange.start, block.contentRange.end),
      ) !== "@AGENTS.md\n"
    ) {
      issues.push({
        code: "instruction_bridge_target_invalid",
        severity: "error",
        path: value.target.path,
        message: "The provider entry managed block differs from the profile's canonical import.",
      });
    }
  }
}

async function lintRepositoryLayout(
  root: string,
  issues: KnowledgeLintIssue[],
  preparedScan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
): Promise<void> {
  // ADR-0687: in store mode, moved roots stay empty and the Prettier frozen list stays current.
  issues.push(...(await lintKnowledgeStoreMode(root, await loadRepositoryKnowledgePolicy(root))));
  const layout = await evaluateCurrentRepositoryDocumentLayout({
    repositoryRoot: root,
    operations: [],
    preparedScan,
  });
  for (const blocker of layout.blockers) {
    issues.push({
      code: blocker.code,
      severity: "error",
      path: "directory" in blocker ? blocker.directory : "scope" in blocker ? blocker.scope : ".",
      message: `The current repository document layout violates ${describeDocumentLayoutFinding(blocker)}.`,
    });
  }
  // ADR-0583: overflow that existed before any Lervo write is user-owned debt, not a failure.
  for (const advisory of layout.advisories) {
    issues.push({
      code: advisory.code,
      severity: "warning",
      path: "directory" in advisory ? advisory.directory : ".",
      message: `The repository document layout exceeds ${describeDocumentLayoutFinding(advisory)}. This is an advisory: a write that leaves this directory alone is not blocked.`,
    });
  }
  const taxonomy = await loadDecisionTaxonomy(root);
  const decisionPaths: string[] = [];
  for (const directory of [taxonomy.decisionRoot, ...taxonomy.legacyRoots]) {
    try {
      const entries = await readdir(resolve(root, directory), {
        withFileTypes: true,
        recursive: true,
      });
      for (const entry of entries) {
        if (!entry.isFile() || !/^\d{4}-.+\.md$/u.test(entry.name)) continue;
        decisionPaths.push(
          relative(root, resolve(entry.parentPath, entry.name)).split(sep).join("/"),
        );
      }
    } catch {
      /* a repository need not have decisions */
    }
  }
  for (const path of decisionPaths) {
    const roots = [taxonomy.decisionRoot, ...taxonomy.legacyRoots];
    if (
      roots.some(
        (directory) =>
          path.startsWith(`${directory}/`) && !path.slice(directory.length + 1).includes("/"),
      )
    ) {
      // ADR-0476: an ungrouped decision waits for a semantic route; it is pending, not invalid.
      issues.push({
        code: "ungrouped_decision_document",
        severity: "warning",
        path,
        message:
          "The decision document awaits a semantic route. Add lervo.decision.route metadata naming a configured route, or let the background knowledge resident classify it.",
      });
    }
  }
  for (const blocker of inspectGroupedDecisionPaths(decisionPaths, taxonomy)) {
    const message =
      blocker.code === "decision_leaf_overflow"
        ? `The decision leaf has ${blocker.observedCount} documents and exceeds its configured maximum of ${blocker.configuredMaximum}. Add a semantic route and move the affected decisions.`
        : blocker.code === "legacy_decision_layout"
          ? "The decision remains under a legacy decision root. Run lervo migrate knowledge."
          : "The decision directory is not an allowed route in the tracked repository taxonomy.";
    issues.push({ code: blocker.code, severity: "error", path: blocker.path, message });
  }

  const registries = [
    [structuralBundleDirectory, "yaml"],
    [structuralConceptDirectory, "yaml"],
    [".lervo/knowledge/bundles", "yaml"],
    [".lervo/knowledge/concepts", "yaml"],
    [".lervo/knowledge/claims", "yaml"],
    [".lervo/knowledge/relations", "yaml"],
    [".lervo/knowledge/source-lineage", "yaml"],
    [".lervo/knowledge/instruction-bridges", "yaml"],
    [".lervo/knowledge/document-normalizations", "yaml"],
    [".lervo/generated/semantic-manifests", "json"],
    [".lervo/state/knowledge/candidates", "json"],
  ] as const;
  for (const [directory, extension] of registries) {
    let paths: string[];
    try {
      paths = await listKnowledgeArtifactPaths({
        root,
        directory,
        extension,
        maximumFiles: 20_000,
      });
    } catch {
      continue;
    }
    for (const path of paths) {
      if (!path.slice(directory.length + 1).includes("/"))
        issues.push({
          code: "legacy_flat_artifact",
          severity: "error",
          path,
          message:
            "The ID-addressed artifact requires deterministic two-hex sharding. Run lervo migrate knowledge.",
        });
    }
  }
}

/** What the lint says about a generation manifest, one sentence for each finding. */
const GENERATION_MANIFEST_MESSAGES = {
  unreadable: "The generation manifest JSON cannot be read.",
  unsafe: "The generation manifest is not a safe regular file.",
  missing:
    "No applied structural knowledge generation exists. Git ignores generated knowledge, so a fresh clone starts here: run `lervo migrate knowledge`.",
} as const;

interface GenerationManifest {
  sourceSnapshotId: string;
  outputs: Array<{ path: string; contentHash: string }>;
}

/** Reads the generation manifests, and reports one that is absent, unsafe or unreadable. */
async function lintGenerationManifests(
  root: string,
  issues: KnowledgeLintIssue[],
): Promise<GenerationManifest[]> {
  const manifests: GenerationManifest[] = [];
  let manifestFound = false;
  for (const path of [structuralManifestPath, legacyStructuralManifestPath]) {
    try {
      const stats = await lstat(resolve(root, path));
      if (!stats.isFile() || stats.isSymbolicLink()) throw new Error();
      manifestFound = true;
      try {
        const value = JSON.parse(
          await readFile(resolve(root, path), "utf8"),
        ) as Partial<GenerationManifest>;
        if (
          typeof value.sourceSnapshotId !== "string" ||
          !Array.isArray(value.outputs) ||
          !value.outputs.every(
            (item) => typeof item?.path === "string" && typeof item.contentHash === "string",
          )
        )
          throw new Error();
        manifests.push(value as GenerationManifest);
      } catch {
        issues.push({
          code: "invalid_generation_manifest",
          severity: "error",
          path,
          message: GENERATION_MANIFEST_MESSAGES.unreadable,
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && manifestFound === false)
        issues.push({
          code: "invalid_generation_manifest",
          severity: "error",
          path,
          message: GENERATION_MANIFEST_MESSAGES.unsafe,
        });
    }
  }
  if (!manifestFound) {
    issues.push({
      code: "missing_generation_manifest",
      severity: "warning",
      path: structuralManifestPath,
      message: GENERATION_MANIFEST_MESSAGES.missing,
    });
  }
  return manifests;
}

function lintNormalizationRecords(
  normalization: DocumentNormalizationLifecycleInspection,
  issues: KnowledgeLintIssue[],
): void {
  for (const record of normalization.records) {
    if (record.status === "invalid")
      issues.push({
        code: "invalid_document_normalization_record",
        severity: "error",
        path: record.path,
        message: "The document normalization lifecycle record is invalid.",
      });
    const historicalPublicReadme =
      record.outputPaths.length === 1 && record.outputPaths[0] === "README.md";
    // ADR-0594: a record whose outputs are all protected files is ignored; no candidate for
    // it can ever be created, so its staleness is not work.
    const protectedFamily =
      record.outputPaths.length > 0 &&
      record.outputPaths.every((path) => !normalizationMayRewrite(path));
    if (record.status === "stale" && !historicalPublicReadme && !protectedFamily)
      issues.push({
        code: "document_normalization_stale",
        severity: "warning",
        path: record.path,
        message:
          "A normalized document family changed after its reviewed rewrite. Create a new content-bound normalization candidate.",
      });
  }
}

export type RepositoryKnowledgeLintOptions = {
  allowTransactionPlanId?: string | EnclosingKnowledgeTransaction;
  preparedNormalization?: DocumentNormalizationLifecycleInspection;
  /** Background passes record the staleness projection; foreground lint only reads it. */
  documentStaleness?: DocumentStalenessLintMode;
  derivations?: DocumentDerivations | undefined;
  /**
   * With "reuse", what each unchanged file came to is kept for the next lint and query (ADR-1058).
   * The default reads every file and writes nothing.
   */
  preparationCache?: LintPreparationCache;
  /** Given by a caller that keeps the Git histories itself, for this lint and its own steps. */
  stalenessGit?: JudgedStalenessGit;
  /** What was read from each document of `preparedScan`, by a caller that has just taken it. */
  documentFacts?: DocumentTextFactsReader;
  /** The concept registry as the caller just read it; without it the lint reads every file. */
  preparedConcepts?: ConceptRegistryReading | undefined;
  /** Where the relation web comes from; by default a lint that keeps its readings refreshes it. */
  relationWeb?: LintRelationWeb;
  /**
   * Verification results and execution events apart from the scan: asked only for a citation the
   * repository does not hold (ADR-1177). A lint given this needs no `supplementalSources`.
   */
  evidence?: EvidenceOutsideScan;
  /** Also tells whether the outputs of each generation are as written (`generatedOutputsHold`). */
  asksGeneratedOutputs?: boolean;
} & RepositoryKnowledgeScanOptions &
  RepositoryKnowledgePreparedScanOptions<RepositorySourceUnitIdentity>;

export async function lintRepositoryKnowledge(
  repositoryRoot: string,
  options: RepositoryKnowledgeLintOptions = {},
): Promise<KnowledgeLintResult> {
  const root = resolve(repositoryRoot);
  if (options.preparationCache !== "reuse")
    return lintRepositoryOnce(
      root,
      options,
      options.stalenessGit ?? gitDocumentStalenessPort(root),
    );
  const store = new PreparationCacheStore(root, Date.now);
  const { stalenessGit: given } = options;
  const { value, unstoredHistories } = await settlingStoppedPreparation(
    { root, store },
    async () =>
      given === undefined
        ? withKeptGitHistory(root, (stalenessGit) =>
            lintRepositoryOnce(root, options, stalenessGit, store),
          )
        : { value: await lintRepositoryOnce(root, options, given, store), unstoredHistories: [] },
  );
  return unstoredHistories.length === 0
    ? value
    : {
        ...value,
        unstoredPreparationCaches: [
          ...(value.unstoredPreparationCaches ?? []),
          ...unstoredHistories,
        ],
      };
}

async function lintRepositoryOnce(
  root: string,
  options: RepositoryKnowledgeLintOptions,
  stalenessGit: JudgedStalenessGit,
  store?: PreparationCacheStore,
): Promise<KnowledgeLintResult> {
  await assertNoKnowledgeMaterializationTransaction({
    repositoryRoot: root,
    ...(options?.allowTransactionPlanId === undefined
      ? {}
      : { allowedPlanId: options.allowTransactionPlanId }),
  });
  const project = await loadProjectManifest(root);
  const policy = await loadRepositoryKnowledgePolicy(root);
  const generated = await generatedKnowledgePaths(root);
  const { scan, factsOf, unstoredPreparationCaches } =
    options.preparedScan === undefined
      ? await scanForLint(
          {
            repositoryRoot: root,
            projectId: project.projectId,
            policy,
            generatedPaths: generated,
            ...(options.supplementalSources === undefined
              ? {}
              : { supplementalSources: options.supplementalSources }),
          },
          { store, derivations: options.derivations },
        )
      : {
          scan: options.preparedScan,
          factsOf:
            options.documentFacts ??
            heldTextFactsReader(documentReferenceReader(options.derivations)),
          unstoredPreparationCaches: [],
        };
  if (scan.projectId !== project.projectId || scan.policyId !== policy.policyId) {
    throw new Error("The prepared knowledge scan does not match the current project policy.");
  }
  const issues: KnowledgeLintIssue[] = [];
  await lintRepositoryLayout(root, issues, scan);
  const normalization =
    options.preparedNormalization ??
    (await inspectConfiguredDocumentNormalization({
      repositoryRoot: root,
      ...(options.supplementalSources === undefined
        ? {}
        : { supplementalSources: options.supplementalSources }),
      ...(options.preparedScan !== undefined || (await leavesOutRecordedGenerations(root, scan))
        ? {
            preparedScan: scan,
            ...(options.preparedScan === undefined ? { documentFacts: factsOf } : {}),
          }
        : {}),
      ...(options.allowTransactionPlanId === undefined
        ? {}
        : { allowTransactionPlanId: options.allowTransactionPlanId }),
    }));
  const rewrite = await inspectRepositoryDocumentRewriters({
    repositoryRoot: root,
    preparedNormalization: normalization,
  });
  for (const blocker of rewrite.blockers) {
    issues.push({
      code: blocker.code,
      severity: "error",
      path: "path" in blocker ? blocker.path : ".lervo/knowledge/document-layout.yaml",
      message: `The current repository document rewrite contract violates ${blocker.code}.`,
    });
  }
  await lintSemanticManifests(root, issues);
  const manifests = await lintGenerationManifests(root, issues);
  await lintInstructionBridgeRecords(root, project.projectId, issues);
  lintNormalizationRecords(normalization, issues);
  await lintPublicationRootResidents({
    root,
    publicationRoot: policy.publicationRoot,
    generatedPaths: generated,
    issues,
  });
  if (scan.coverage === "partial")
    issues.push({
      code: "knowledge_scan_partial",
      severity: "warning",
      path: ".lervo/knowledge/policy.yaml",
      message: `Repository scan coverage is partial: ${scan.skippedForBudget.count} sources and ${scan.skippedForBudget.bytes} bytes skipped for budget (${scan.skippedForBudget.classes.join(", ")}).`,
    });
  const publicationId = repositoryKnowledgePublicationSnapshotId(scan);
  const currentManifest = manifests.find((stored) => stored.sourceSnapshotId === publicationId);
  if (currentManifest === undefined) {
    issues.push({
      code: "materialization_stale",
      severity: "warning",
      path: ".lervo/knowledge",
      message:
        "No generation materializes the current source snapshot. Inspect the knowledge refresh plan.",
    });
  } else {
    await lintGeneratedOutputs({ root, policy, outputs: currentManifest.outputs, issues });
  }
  const generatedOutputsHold =
    options.asksGeneratedOutputs === true
      ? await everyGeneratedOutputHolds({
          ...{ root, policy, manifests },
          knownHashes: options.preparedConcepts?.contentHashes,
        })
      : undefined;
  const drift = await lintDocumentDrift({
    root,
    scan,
    policy,
    generatedPaths: generated,
    taxonomy: await loadDecisionTaxonomy(root).catch(() => null),
    normalizationRecords: normalization.records,
    // Transaction-bound stage checks compare errors only; staleness reads committed history.
    staleness:
      options.allowTransactionPlanId !== undefined
        ? "skip"
        : (options.documentStaleness ?? "evaluate"),
    stalenessGit,
    factsOf,
    relationWeb: options.relationWeb ?? (options.preparationCache === "reuse" ? "refresh" : "read"),
  });
  issues.push(...drift.issues);
  const unstored = [...unstoredPreparationCaches, ...drift.unstoredPreparationCaches];
  const checkedConcepts = await lintStoredKnowledge({
    root,
    scan,
    materialized: currentManifest !== undefined,
    issues,
    evidence: options.evidence,
    preparedConcepts: options.preparedConcepts,
  });
  return {
    schemaVersion: 1,
    repositoryRoot: root,
    coverage: scan.coverage,
    skippedForBudget: scan.skippedForBudget,
    valid: issues.every((issue) => issue.severity !== "error"),
    checkedConcepts,
    issues,
    ...(unstored.length === 0 ? {} : { unstoredPreparationCaches: unstored }),
    ...(generatedOutputsHold === undefined ? {} : { generatedOutputsHold }),
    ...(drift.documentStaleness === undefined
      ? {}
      : { documentStaleness: drift.documentStaleness }),
  };
}
