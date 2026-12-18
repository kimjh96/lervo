import { lstat, readdir } from "node:fs/promises";
import { extname, relative, resolve, sep } from "node:path";

import type { DecisionTaxonomy } from "@lervo/project";

import {
  agentArtifactFields,
  binaryExtensions,
  repositorySourceKindForPath,
  secretCandidatePath,
} from "./repository-source-classification.js";
import { isIgnorableFilesystemMetadata, isNestedGitWorkingTree } from "./filesystem-metadata.js";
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
  type ObserveGitRevision,
} from "./git-revision-source.js";
import { repositoryAgentArtifactForPath } from "./agent-artifact-profile.js";
import type { ObserveGitIgnoredPaths } from "./git-ignored-paths.js";
import { observeGitScanOpening } from "./git-scan-opening.js";
import {
  scanDocumentTaxonomy,
  type RepositoryScanFingerprintRecorder,
} from "./scan-fingerprint.js";
import { compareScanPaths, repositoryScanPriority } from "./scan-priority.js";
import { admitRetainedContent, type ScanRetentionCandidate } from "./scan-retention.js";
import type { RepositoryFileReadCache } from "./file-read-cache.js";
import type { SourceUnitCache } from "./source-unit-cache.js";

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

/** Lists one directory of the walk unless its scan was abandoned (ADR-0825). */
async function listUnlessAbandoned(directory: string, signal: AbortSignal | undefined) {
  signal?.throwIfAborted();
  return readdir(directory, { withFileTypes: true });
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
  const opening = await observeGitScanOpening(root, input);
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

  const walk = async (directory: string): Promise<void> => {
    const entries = await listUnlessAbandoned(directory, input.signal);
    fingerprint?.directory(directory, entries);
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (isIgnorableFilesystemMetadata(entry)) continue;
      const absolute = resolve(directory, entry.name);
      const path = relative(root, absolute).split(sep).join("/");
      const identityPath = sourceLineages.identityPathByCurrentPath.get(path);
      const identityFields = identityPath === undefined ? {} : { identityPath };
      const sourceId = stableId("src", { projectId: input.projectId, path: identityPath ?? path });
      if (path.startsWith("../") || path === "..") {
        throw new RepositoryKnowledgeError(
          "knowledge_source_unsafe",
          `${path} escapes the repository root.`,
        );
      }
      if (excludes(path)) {
        if (entry.isFile() || entry.isSymbolicLink()) {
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
        }
        continue;
      }
      if (gitIgnored.ignores(path, entry.isDirectory())) continue;
      if (entry.isSymbolicLink()) {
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
      if (entry.isDirectory()) {
        if (!(await isNestedGitWorkingTree(absolute))) await walk(absolute);
        else fingerprint?.nestedWorkingTree(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      visitedFiles += 1;
      if (visitedFiles > input.policy.limits.maxFiles) {
        throw new RepositoryKnowledgeError(
          "knowledge_source_limit_exceeded",
          "The repository file count exceeds the policy limit.",
        );
      }
      const exactStats = await lstat(absolute, { bigint: true }).catch(
        (error: NodeJS.ErrnoException) => {
          throw error.code === "ENOENT" ? concurrentSourceChange(path) : error;
        },
      );
      const stats = { size: Number(exactStats.size) };
      const id = sourceId;
      if (input.generatedPaths?.has(path)) {
        continue;
      }
      fingerprint?.file(path, absolute, exactStats);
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
  };
  await walk(root);
  const revisionSourceId = stableId("src", {
    projectId: input.projectId,
    path: GIT_REVISION_SOURCE_PATH,
  });
  if (revisionBefore.status === "observed") {
    const revisionBytes = Buffer.byteLength(revisionBefore.content);
    const source: RepositorySource = {
      sourceId: revisionSourceId,
      path: GIT_REVISION_SOURCE_PATH,
      kind: "revision_metadata",
      status: "included",
      classification: "ordinary",
      byteCount: revisionBytes,
      contentHash: sha256(revisionBefore.content),
      content: revisionBefore.content,
      origin: "git_revision_adapter",
    };
    candidates.push({
      path: source.path,
      byteCount: revisionBytes,
      priority: repositoryScanPriority(source.path, taxonomy),
      read: async () => source,
    });
  } else {
    sources.push({
      sourceId: revisionSourceId,
      path: GIT_REVISION_SOURCE_PATH,
      kind: "revision_metadata",
      status: "unsupported",
      classification: "unsupported",
      byteCount: 0,
      contentHash: null,
      reason: revisionBefore.reason,
      origin: "git_revision_adapter",
    });
  }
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
