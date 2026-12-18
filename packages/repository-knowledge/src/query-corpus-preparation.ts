import { MAX_CONTEXT_SOURCE_BYTES } from "@lervo/context";

import { loadDecisionTaxonomy } from "@lervo/project";
import { citedFreshness } from "./concept-freshness.js";
import { ConceptSidecarCache } from "./concept-sidecar-cache.js";
import { RepositoryFileReadCache } from "./file-read-cache.js";
import { archiveScopes, historicalDocumentMarker } from "./historical-documents.js";
import { analyzeRepositoryKnowledgeImpact } from "./impact.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import type { PreparedCorpus } from "./prepared-corpus.js";
import { repositoryKnowledgePublicationSnapshotId } from "./publication-snapshot.js";
import type { PreparedKnowledgeEntry } from "./query-evaluation.js";
import { readKnowledgeQueryPublications } from "./query-publications.js";
import { QueryReadRecorder, type KnowledgeReadObservation } from "./query-read-observation.js";
import type { RepositoryScanFingerprint } from "./scan-fingerprint.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { observedOnlySource } from "./scan-retention.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import { scanRepositoryKnowledge, scanRepositoryKnowledgeFingerprinted } from "./scanner.js";
import { SourceUnitCache } from "./source-unit-cache.js";
import {
  loadStoredBundleSnapshots,
  loadStoredClaims,
  loadStoredConcepts,
  type StoredClaim,
} from "./store-reader.js";
import type {
  KeyedPreparationProjection,
  KnowledgeQueryResult,
  PreparationCacheName,
  RepositoryKnowledgeScan,
  UnstoredPreparationCache,
} from "./types.js";

/** A corpus prepared from the repository, with what it was read from and the caches it used. */
export interface FreshPreparedCorpus {
  corpus: PreparedCorpus;
  /** The per-concept caches this preparation read and extended, in storing order. */
  caches: [PreparationCacheName, KeyedPreparationProjection | null | undefined][];
  /** Why a per-file cache, stored as soon as the scan ended, was not stored. */
  unstoredScanCaches: UnstoredPreparationCache[];
  /** Null when no store keeps the corpus, or when an input cannot be observed again exactly. */
  fingerprint: RepositoryScanFingerprint | null;
  /** Null when no store keeps the corpus. */
  reads: KnowledgeReadObservation | null;
}

/**
 * Prepares the corpus from the repository and stored knowledge (ADR-0837). Each read beyond the
 * walk is observed before it is read, so a write during preparation is seen by the next check.
 */
export async function prepareKnowledgeQueryCorpus(input: {
  scan: RepositoryKnowledgeScanInput;
  store: PreparationCacheStore | undefined;
  /** What a missed reuse check observed; the fingerprinted scan reads it instead of observing. */
  observations: RepositoryScanObservations;
  signal?: AbortSignal;
}): Promise<FreshPreparedCorpus> {
  const { store, signal } = input;
  const root = input.scan.repositoryRoot;
  // Without a store nothing is kept for another process, so nothing is observed for one.
  const recorder = store === undefined ? undefined : new QueryReadRecorder(root, Date.now);
  await recorder?.storedKnowledge(signal);
  const { scan, fingerprint, unstoredScanCaches } =
    store === undefined
      ? {
          scan: await scanRepositoryKnowledge(input.scan),
          fingerprint: null,
          unstoredScanCaches: [],
        }
      : await scanKeepingFileCaches(input.scan, store, input.observations);
  const currentUnits = new Set(scan.units.map((unit) => unit.unitVersionId));
  const currentPublication = repositoryKnowledgePublicationSnapshotId(scan);
  const bundleSnapshots = await loadStoredBundleSnapshots(root);
  const impact = await analyzeRepositoryKnowledgeImpact({ repositoryRoot: root, scan });
  signal?.throwIfAborted();
  const conceptImpact = new Map(
    impact.items
      .filter((item) => item.subjectKind === "concept")
      .map((item) => [item.subjectId, item.freshness]),
  );
  const claimsByConcept = new Map<string, StoredClaim[]>();
  for (const stored of await loadStoredClaims(root)) {
    if (stored.value === null) continue;
    const values = claimsByConcept.get(stored.value.conceptId) ?? [];
    values.push(stored.value);
    claimsByConcept.set(stored.value.conceptId, values);
  }
  const archiveScopePaths = archiveScopes(await loadDecisionTaxonomy(root).catch(() => null));
  const conceptCache =
    store === undefined ? undefined : new ConceptSidecarCache(await store.read("concept-sidecars"));
  const storedConcepts = await loadStoredConcepts(root, conceptCache, signal);
  signal?.throwIfAborted();
  // A publication whose source text was not retained is not reread for the query either.
  const skippedPaths = new Set(scan.sources.filter(observedOnlySource).map((s) => s.path));
  const read = storedConcepts.filter(
    (stored) => stored.value === null || !skippedPaths.has(stored.value.path),
  );
  if (fingerprint !== null)
    await recorder?.publications(
      read.flatMap((stored) => (stored.value === null ? [] : [stored.value.path])),
      {
        directories: new Set(fingerprint.directories.keys()),
        files: new Set(fingerprint.files.keys()),
      },
      signal,
    );
  const publications = await readKnowledgeQueryPublications(
    root,
    read,
    Math.min(input.scan.policy.limits.maxFileBytes, MAX_CONTEXT_SOURCE_BYTES),
    signal,
  );
  signal?.throwIfAborted();
  const entries = publications.map((publication) =>
    preparedKnowledgeEntry(publication, {
      linkedClaims: claimsByConcept.get(publication.concept.conceptId) ?? [],
      freshness:
        conceptImpact.get(publication.concept.conceptId) ??
        citedFreshness(publication.concept, {
          currentUnits,
          observedOnly: skippedPaths.size > 0,
          compiledFrom: bundleSnapshots.get(publication.concept.path),
          currentPublication,
        }),
      archiveScopes: archiveScopePaths,
    }),
  );
  return {
    corpus: {
      coverage: scan.coverage,
      skippedForBudget: scan.skippedForBudget,
      retention: scan.retention,
      sourceSnapshotId: scan.snapshotId,
      impactReportId: impact.reportId,
      entries,
    },
    caches: [["concept-sidecars", conceptCache?.snapshot()]],
    unstoredScanCaches,
    fingerprint,
    reads: recorder?.finish() ?? null,
  };
}

/**
 * Scans with the per-file caches and stores them as soon as the scan ends (ADR-0838), so a deadline
 * that passes in a later stage does not throw away the readings and extractions this scan paid
 * for. A scan that fails or is abandoned stores what it finished and then fails as it would have;
 * a write that fails on that path is reported by the next preparation that completes, which stores
 * the same caches again.
 */
async function scanKeepingFileCaches(
  input: RepositoryKnowledgeScanInput,
  store: PreparationCacheStore,
  observations: RepositoryScanObservations,
): Promise<{
  scan: RepositoryKnowledgeScan;
  fingerprint: RepositoryScanFingerprint | null;
  unstoredScanCaches: UnstoredPreparationCache[];
}> {
  const sourceUnitCache = new SourceUnitCache(await store.read("source-units"));
  const fileReadCache = new RepositoryFileReadCache(await store.read("file-reads"), Date.now);
  const scanned = await scanRepositoryKnowledgeFingerprinted(
    { ...input, sourceUnitCache, fileReadCache },
    observations,
  ).catch(async (error: unknown) => {
    await store.write([
      ["file-reads", fileReadCache.abandonedSnapshot()],
      ["source-units", sourceUnitCache.abandonedSnapshot()],
    ]);
    throw error;
  });
  const unstoredScanCaches = await store.write([
    ["file-reads", fileReadCache.snapshot()],
    ["source-units", sourceUnitCache.snapshot()],
  ]);
  // Unchanged packed units need not stay alive during impact analysis and index construction.
  sourceUnitCache.release();
  fileReadCache.release();
  return { ...scanned, unstoredScanCaches };
}

/** One publication as the index holds it: its hit, its search text, and its history. */
function preparedKnowledgeEntry(
  {
    concept,
    content,
    contentHash,
  }: Awaited<ReturnType<typeof readKnowledgeQueryPublications>>[number],
  context: {
    linkedClaims: readonly StoredClaim[];
    freshness: KnowledgeQueryResult["hits"][number]["freshness"];
    archiveScopes: ReturnType<typeof archiveScopes>;
  },
): PreparedKnowledgeEntry {
  const assurance =
    context.linkedClaims.length > 0 || concept.assurance === "human_reviewed"
      ? "human_reviewed"
      : "unreviewed";
  const searchText = `${content}\n${context.linkedClaims.map((claim) => claim.statement).join("\n")}`;
  return {
    hit: {
      conceptId: concept.conceptId,
      title: concept.title,
      path: concept.path,
      ownership: concept.ownership,
      assurance,
      freshness: context.freshness,
      contentHash,
    },
    searchText,
    historical:
      concept.ownership === "user" &&
      historicalDocumentMarker({
        path: concept.path,
        content,
        archiveScopes: context.archiveScopes,
      }) !== null,
  };
}
