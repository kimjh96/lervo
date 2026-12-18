import { extname, resolve } from "node:path";

import type { DecisionTaxonomy } from "@lervo/project";

import {
  agentArtifactFields,
  binaryExtensions,
  repositorySourceKindForPath,
  secretCandidatePath,
} from "./repository-source-classification.js";
import { compileKnowledgeScannerExclusion } from "./knowledge-intake-policy.js";
import { sha256, stableId } from "./integrity.js";
import { loadDocumentMoveLineages } from "./source-lineage.js";
import type {
  RepositoryKnowledgePolicy,
  RepositorySource,
  RepositorySupplementalSource,
} from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";
import {
  GIT_REVISION_SOURCE_PATH,
  observeGitHeadRevision,
  type GitRevisionObservation,
  type ObserveGitRevision,
} from "./git-revision-source.js";
import { repositoryAgentArtifactForPath } from "./agent-artifact-profile.js";
import type { ObserveGitIgnoredPaths } from "./git-ignored-paths.js";
import {
  scanDocumentTaxonomy,
  type RepositoryScanFingerprintRecorder,
} from "./scan-fingerprint.js";
import { compareScanPaths, repositoryScanPriority } from "./scan-priority.js";
import { admitRetainedContent, type ScanRetentionCandidate } from "./scan-retention.js";
import type { RepositoryFileReadCache } from "./file-read-cache.js";
import type { SourceUnitCache } from "./source-unit-cache.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { walkRepositoryScanTree } from "./scan-walk.js";

import {
  concurrentSourceChange,
  readObservedSourceText,
  readRepositoryFileSource,
} from "./scanner-file-source.js";

export interface RepositoryKnowledgeScanInput {
  repositoryRoot: string;
  projectId: string;
  policy: RepositoryKnowledgePolicy;
  generatedPaths?: ReadonlySet<string>;
  observeRevision?: ObserveGitRevision;
  observeIgnoredPaths?: ObserveGitIgnoredPaths;
  supplementalSources?: readonly RepositorySupplementalSource[];
  sourceUnitFailureMode?: "fail" | "file_only";
  sourceUnitCache?: SourceUnitCache;
  /** Earlier readings of unchanged files; without it every admitted candidate is read. */
  fileReadCache?: RepositoryFileReadCache;
  /** Abandons the scan at its next directory entry or file read; see the scan options. */
  signal?: AbortSignal;
}

/** A read that refuses to start once its scan was abandoned (ADR-0825). */
function abandonable<T>(signal: AbortSignal | undefined, read: () => T): () => T {
  return () => {
    signal?.throwIfAborted();
    return read();
  };
}

/** A supplemental evidence source breaks its contract, apart from colliding with another path. */
function supplementalSourceMalformed(supplemental: RepositorySupplementalSource): boolean {
  return (
    !/^@(?:verification|event)\/[a-z][a-z0-9_]{2,150}$/u.test(supplemental.path) ||
    supplemental.content.includes("\0") ||
    !/^[a-z][a-z0-9._+-]{2,127}$/u.test(supplemental.adapter) ||
    supplemental.locator.length === 0 ||
    supplemental.locator.length > 300 ||
    supplemental.title.length === 0 ||
    supplemental.title.length > 300 ||
    (supplemental.kind === "verification_result" && supplemental.unitKind !== "verification") ||
    (supplemental.kind === "execution_event" && supplemental.unitKind !== "event")
  );
}

export async function readRepositoryKnowledgeSources(
  input: RepositoryKnowledgeScanInput,
  observations: RepositoryScanObservations,
  fingerprint?: RepositoryScanFingerprintRecorder,
) {
  const root = resolve(input.repositoryRoot);
  const fileReadCache = input.fileReadCache;
  fileReadCache?.begin();
  const sourceLineages = await loadDocumentMoveLineages({
    repositoryRoot: root,
    projectId: input.projectId,
  });
  const observeRevision = input.observeRevision ?? observeGitHeadRevision;
  const opening = await observations.opening(root, input);
  const revisionBefore = opening.revisionBefore;
  const sources: RepositorySource[] = [];
  const excludes = compileKnowledgeScannerExclusion(input.policy);
  // Git-ignored untracked paths carry no repository knowledge (ADR-0433), so the scan never reads
  // them. Without this, a virtual environment or build output fills the read budget.
  const gitIgnored = await opening.observeIgnoredPaths();
  const taxonomy = await scanDocumentTaxonomy(root);
  fingerprint?.layout(sourceLineages, taxonomy);
  fingerprint?.git(revisionBefore, gitIgnored);
  const candidates: ScanRetentionCandidate[] = [];
  let visitedFiles = 0;

  const fileLimitExceeded = () =>
    new RepositoryKnowledgeError(
      "knowledge_source_limit_exceeded",
      "The repository file count exceeds the policy limit.",
    );
  const walked = await walkRepositoryScanTree({
    root,
    observations,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    excluded: excludes,
    ignored: (path, isDirectory) => gitIgnored.ignores(path, isDirectory),
    maxFiles: input.policy.limits.maxFiles,
  });
  // The steps come in sorted depth-first order, so sources, candidates, the fingerprint, and the
  // file count are recorded exactly as a sequential walk records them.
  for (const step of walked.steps) {
    if (step.kind === "failure") throw step.error;
    if (step.kind === "listing") {
      fingerprint?.directory(step.directory, step.entries);
      continue;
    }
    if (step.kind === "nested_working_tree") {
      fingerprint?.nestedWorkingTree(step.absolute);
      continue;
    }
    const path = step.path;
    const identityPath = sourceLineages.identityPathByCurrentPath.get(path);
    const identityFields = identityPath === undefined ? {} : { identityPath };
    const sourceId = stableId("src", { projectId: input.projectId, path: identityPath ?? path });
    if (step.kind === "excluded") {
      sources.push({
        sourceId,
        path,
        ...identityFields,
        kind: repositorySourceKindForPath(path),
        ...agentArtifactFields(path),
        status: "excluded",
        classification: "ordinary",
        byteCount: 0,
        contentHash: null,
        reason: "policy_excluded",
      });
      continue;
    }
    if (step.kind === "symbolic_link") {
      sources.push({
        sourceId,
        path,
        ...identityFields,
        kind: repositorySourceKindForPath(path),
        ...agentArtifactFields(path),
        status: "unsupported",
        classification: "unsupported",
        byteCount: 0,
        contentHash: null,
        reason: "symbolic_link",
      });
      continue;
    }
    visitedFiles += 1;
    if (visitedFiles > input.policy.limits.maxFiles) throw fileLimitExceeded();
    if (step.stat.kind === "skipped") throw fileLimitExceeded();
    if (step.stat.kind === "failed") {
      const error = step.stat.error as NodeJS.ErrnoException;
      throw error.code === "ENOENT" ? concurrentSourceChange(path) : error;
    }
    const absolute = step.absolute;
    const exactStats = step.stat.stats;
    const stats = { size: Number(exactStats.size) };
    const id = sourceId;
    if (input.generatedPaths?.has(path)) {
      continue;
    }
    fingerprint?.file(path, absolute, exactStats, step.stat.observedAtMilliseconds);
    if (secretCandidatePath(path)) {
      sources.push({
        sourceId: id,
        path,
        ...identityFields,
        kind: repositorySourceKindForPath(path),
        ...agentArtifactFields(path),
        status: "excluded",
        classification: "secret_candidate",
        byteCount: stats.size,
        contentHash: null,
        reason: "secret_candidate_bytes_not_read",
      });
      continue;
    }
    const artifactProfile = repositoryAgentArtifactForPath(path);
    const boundedOpaqueResource = artifactProfile?.contentHandling === "opaque_resource";
    if (stats.size > input.policy.limits.maxFileBytes && !boundedOpaqueResource) {
      sources.push({
        sourceId: id,
        path,
        ...identityFields,
        kind: repositorySourceKindForPath(path),
        ...agentArtifactFields(path),
        status: "unsupported",
        classification: "unsupported",
        byteCount: stats.size,
        contentHash: null,
        reason: "file_size_limit",
      });
      continue;
    }
    const source: RepositorySource = {
      sourceId: id,
      path,
      ...identityFields,
      kind: repositorySourceKindForPath(path),
      ...agentArtifactFields(path),
      status: "unsupported",
      classification: "unsupported",
      byteCount: stats.size,
      contentHash: null,
    };
    if (binaryExtensions.has(extname(path).toLowerCase()) && !boundedOpaqueResource) {
      sources.push({ ...source, kind: "other", reason: "binary_file" });
      continue;
    }
    candidates.push({
      path,
      byteCount: stats.size,
      priority: repositoryScanPriority(path, taxonomy),
      read: abandonable(input.signal, () =>
        fileReadCache === undefined
          ? readRepositoryFileSource(absolute, source)
          : fileReadCache.source(absolute, exactStats, source),
      ),
    });
  }
  if (walked.passedFileLimit) throw fileLimitExceeded();
  const revision = gitRevisionScanInput(input.projectId, revisionBefore, taxonomy);
  if ("candidate" in revision) candidates.push(revision.candidate);
  else sources.push(revision.source);
  const supplemental = supplementalCandidates({
    supplementalSources: input.supplementalSources ?? [],
    projectId: input.projectId,
    limits: input.policy.limits,
    visitedFiles,
    // A set keeps the collision check linear; event-heavy repositories supply thousands of units.
    repositorySourcePaths: new Set([...sources, ...candidates].map((source) => source.path)),
    taxonomy,
  });
  candidates.push(...supplemental.candidates);
  const admitted = await admitRetainedContent({
    projectId: input.projectId,
    maxTotalBytes: input.policy.limits.maxTotalBytes,
    candidates,
    readText: (source) => fileReadCache?.text(root, source) ?? readObservedSourceText(root, source),
  });
  sources.push(...admitted.sources);
  if (JSON.stringify(await observeRevision(root)) !== JSON.stringify(revisionBefore))
    throw new RepositoryKnowledgeError(
      "source_bytes_changed",
      "The repository revision changed during the scan.",
    );
  return {
    sources,
    observedUnits: admitted.observedUnits,
    supplementalByPath: supplemental.byPath,
    sourceLineages,
    coverage: admitted.coverage,
    skippedForBudget: {
      ...admitted.skippedForBudget,
      count: admitted.skippedForBudget.count + supplemental.skipped.count,
      bytes: admitted.skippedForBudget.bytes + supplemental.skipped.bytes,
    },
    retention: admitted.retention,
  };
}

/**
 * The Git revision observed at the scan's start becomes a retention candidate whose bytes are
 * that revision; a revision that could not be observed becomes an unsupported source with its
 * reason.
 */
function gitRevisionScanInput(
  projectId: string,
  revision: GitRevisionObservation,
  taxonomy: DecisionTaxonomy,
): { candidate: ScanRetentionCandidate } | { source: RepositorySource } {
  const sourceId = stableId("src", { projectId, path: GIT_REVISION_SOURCE_PATH });
  if (revision.status !== "observed")
    return {
      source: {
        sourceId,
        path: GIT_REVISION_SOURCE_PATH,
        kind: "revision_metadata",
        status: "unsupported",
        classification: "unsupported",
        byteCount: 0,
        contentHash: null,
        reason: revision.reason,
        origin: "git_revision_adapter",
      },
    };
  const byteCount = Buffer.byteLength(revision.content);
  const source: RepositorySource = {
    sourceId,
    path: GIT_REVISION_SOURCE_PATH,
    kind: "revision_metadata",
    status: "included",
    classification: "ordinary",
    byteCount,
    contentHash: sha256(revision.content),
    content: revision.content,
    origin: "git_revision_adapter",
  };
  return {
    candidate: {
      path: source.path,
      byteCount,
      priority: repositoryScanPriority(source.path, taxonomy),
      read: async () => source,
    },
  };
}

/**
 * Supplemental evidence sources become retention candidates after the repository files: one past
 * the file count is skipped for budget (ADR-0554), and a malformed or colliding one fails the scan.
 */
function supplementalCandidates(input: {
  supplementalSources: readonly RepositorySupplementalSource[];
  projectId: string;
  limits: RepositoryKnowledgePolicy["limits"];
  visitedFiles: number;
  repositorySourcePaths: ReadonlySet<string>;
  taxonomy: DecisionTaxonomy;
}) {
  const candidates: ScanRetentionCandidate[] = [];
  const byPath = new Map<string, RepositorySupplementalSource>();
  const skipped = { count: 0, bytes: 0 };
  let visitedFiles = input.visitedFiles;
  // Which sources survive the file count must not depend on the host locale.
  for (const supplemental of [...input.supplementalSources].sort((left, right) =>
    compareScanPaths(left.path, right.path),
  )) {
    if (
      supplementalSourceMalformed(supplemental) ||
      byPath.has(supplemental.path) ||
      input.repositorySourcePaths.has(supplemental.path)
    ) {
      throw new RepositoryKnowledgeError(
        "knowledge_evidence_source_invalid",
        "The supplemental evidence source contract is invalid.",
      );
    }
    const byteCount = Buffer.byteLength(supplemental.content);
    // ADR-0554: evidence windows yield to repository files; sources past the count are skipped
    // for budget instead of failing the scan, so a long history never stops knowledge.
    if (visitedFiles >= input.limits.maxFiles) {
      skipped.count += 1;
      skipped.bytes += byteCount;
      continue;
    }
    visitedFiles += 1;
    if (byteCount > input.limits.maxFileBytes) {
      throw new RepositoryKnowledgeError(
        "knowledge_source_limit_exceeded",
        "A supplemental evidence source exceeds the file byte limit.",
      );
    }
    byPath.set(supplemental.path, supplemental);
    const source: RepositorySource = {
      sourceId: stableId("src", { projectId: input.projectId, path: supplemental.path }),
      path: supplemental.path,
      kind: supplemental.kind,
      status: "included",
      classification: supplemental.classification,
      byteCount,
      contentHash: sha256(supplemental.content),
      content: supplemental.content,
      origin: supplemental.origin,
    };
    candidates.push({
      path: source.path,
      byteCount,
      priority: repositoryScanPriority(source.path, input.taxonomy),
      read: async () => source,
      supplemental,
    });
  }
  return { candidates, byPath, skipped };
}
