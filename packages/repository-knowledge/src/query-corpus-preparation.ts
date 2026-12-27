import { resolve } from "node:path";

import { loadDecisionTaxonomy } from "@lervo/project";
import { citedFreshness } from "./concept-freshness.js";
import { currentDocumentConcepts } from "./current-document-concepts.js";
import { RepositoryFileReadCache } from "./file-read-cache.js";
import { archiveScopes } from "./historical-documents.js";
import { analyzeRepositoryKnowledgeImpact } from "./impact.js";
import { KeptScanIndex } from "./kept-scan-index.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import { PreparedConceptReads, type ConceptReadStamps } from "./prepared-concept-reads.js";
import type { PreparedCorpus, PreparedCorpusKey } from "./prepared-corpus.js";
import {
  preparedEntryJudgment,
  preparedKnowledgeEntry,
  type PreparedEntryJudgment,
} from "./prepared-entry.js";
import { repositoryPublicationMessages } from "./publication-language.js";
import { legacyPublicationSnapshotId } from "./legacy-snapshot-ids.js";
import { repositoryKnowledgePublicationSnapshotId } from "./publication-snapshot.js";
import { readKnowledgeQueryPublications } from "./query-publications.js";
import { QueryReadRecorder, type KnowledgeReadObservation } from "./query-read-observation.js";
import { safePublicationPath } from "./repository-publication-files.js";
import type { RepositoryScanFingerprint } from "./scan-fingerprint.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { observedOnlySource } from "./scan-retention.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import { scanRepositoryKnowledge, scanRepositoryKnowledgeFingerprinted } from "./scanner.js";
import { SourceUnitCache } from "./source-unit-cache.js";
import {
  type EvidenceConsultation,
  recordedEvidence,
  type SupplementalEvidenceUnits,
} from "./supplemental-evidence-units.js";
import {
  loadStoredBundleSnapshots,
  loadStoredClaims,
  loadStoredConcepts,
  type StoredClaim,
} from "./store-reader.js";
import type {
  KeyedPreparationProjection,
  PreparationCacheName,
  RepositoryKnowledgeScan,
  RepositorySourceUnitIdentity,
  UnstoredPreparationCache,
} from "./types.js";
import { unsearchedDocuments } from "./unsearched-documents.js";

/** A corpus prepared from the repository, with what it was read from and the caches it used. */
export interface FreshPreparedCorpus {
  corpus: PreparedCorpus;
  /**
   * Each entry's kept concept read, or undefined when it was not kept, and its judgments; in entry
   * order. Empty when no store keeps the corpus.
   */
  witnessed: [read: string | undefined, judgment: PreparedEntryJudgment][];
  /** The per-concept caches this preparation read and extended, in storing order. */
  caches: [PreparationCacheName, KeyedPreparationProjection | null | undefined][];
  /** Why a per-file cache, stored as soon as the scan ended, was not stored. */
  unstoredScanCaches: UnstoredPreparationCache[];
  /** Null when no store keeps the corpus, or when an input cannot be observed again exactly. */
  fingerprint: RepositoryScanFingerprint | null;
  /** Null when no store keeps the corpus. */
  reads: KnowledgeReadObservation | null;
  /** What impact analysis asked of the evidence window; null when it asked nothing. */
  evidence: EvidenceConsultation | null;
}

/**
 * Prepares the corpus from the repository and stored knowledge (ADR-0837). Each read beyond the
 * walk is observed before it is read, so a write during preparation is seen by the next check. A
 * concept file or walked publication whose stamp still vouches for the bytes an earlier query read
 * is not read again (pli_6dcbd9c3).
 */
export async function prepareKnowledgeQueryCorpus(input: {
  scan: RepositoryKnowledgeScanInput;
  /** Where the corpus is kept, and the code and inputs it is kept under; undefined keeps nothing. */
  store: { cache: PreparationCacheStore; key: PreparedCorpusKey } | undefined;
  /** What a missed reuse check observed; the fingerprinted scan reads it instead of observing. */
  observations: RepositoryScanObservations;
  /** The evidence window, apart from the scan, that claims and relations may cite (ADR-0840). */
  evidence?: SupplementalEvidenceUnits;
  signal?: AbortSignal;
}): Promise<FreshPreparedCorpus> {
  const { signal } = input;
  const evidence = recordedEvidence(input.evidence);
  const store = input.store?.cache;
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
  const kept =
    input.store === undefined || recorder === undefined
      ? undefined
      : new PreparedConceptReads(
          await input.store.cache.read("corpus"),
          input.store.key,
          conceptReadStamps(root, recorder, fingerprint),
        );
  const currentUnits = new Set(scan.units.map((unit) => unit.unitVersionId));
  const currentPublication = {
    snapshotId: repositoryKnowledgePublicationSnapshotId(scan),
    legacySnapshotId: () => legacyPublicationSnapshotId(scan),
  };
  const bundleSnapshots = await loadStoredBundleSnapshots(root);
  const impact = await analyzeRepositoryKnowledgeImpact({
    repositoryRoot: root,
    scan,
    evidence: evidence.evidence,
  });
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
  const storedConcepts = await loadStoredConcepts(
    root,
    undefined,
    signal,
    kept === undefined ? undefined : (file) => kept.concept(file),
  );
  signal?.throwIfAborted();
  const { language } = input.scan.policy.publication;
  const titles = {
    language,
    fallback: repositoryPublicationMessages(language).sourceTitleFallback,
  };
  const concepts = currentDocumentConcepts({
    scan,
    stored: storedConcepts,
    language,
    fallbackTitle: titles.fallback,
  });
  // A publication whose source text was not retained is not reread for the query either.
  const skippedPaths = new Set(scan.sources.filter(observedOnlySource).map((s) => s.path));
  const read = concepts.filter(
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
  const { publications, unread } = await readKnowledgeQueryPublications(
    root,
    read,
    input.scan.policy.limits.maxFileBytes,
    signal,
    kept === undefined ? undefined : (file, concept) => kept.publication(file, concept),
  );
  signal?.throwIfAborted();
  kept?.keep(concepts, publications);
  // A registered document that is gone is no gap; one the scan just read is.
  const unsearched = unsearchedDocuments(scan, currentUnread(scan, unread));
  const judged = publications.map((publication) => ({
    publication,
    judgment: preparedEntryJudgment(publication, {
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
      titles,
    }),
  }));
  return {
    corpus: {
      coverage: scan.coverage,
      skippedForBudget: scan.skippedForBudget,
      retention: scan.retention,
      unsearchedDocuments: unsearched,
      sourceSnapshotId: scan.snapshotId,
      impactReportId: impact.reportId,
      entries: judged.map(({ publication, judgment }) =>
        preparedKnowledgeEntry(publication, judgment),
      ),
    },
    witnessed:
      kept === undefined
        ? []
        : judged.map(({ publication, judgment }) => [
            kept.keyOfPublication(publication.file),
            judgment,
          ]),
    // The concept reads are stored before any witness names them.
    caches:
      kept === undefined
        ? []
        : [
            ["corpus", kept.snapshot()],
            ["scan-index", KeptScanIndex.of(scan)?.projection()],
          ],
    unstoredScanCaches,
    // A read that failed after the scan may succeed next time, so no witness keeps its absence.
    fingerprint: unsearched.some(({ reason }) => reason === "unreadable") ? null : fingerprint,
    reads: recorder?.finish() ?? null,
    evidence: evidence.consulted(),
  };
}

/** The unread publications that the scan holds as current sources. */
function currentUnread(
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>,
  unread: readonly string[],
): ReadonlySet<string> {
  if (unread.length === 0) return new Set();
  const failed = new Set(unread);
  return new Set(
    scan.sources
      .filter((source) => source.status === "included" && failed.has(source.path))
      .map((source) => source.path),
  );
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
  /** Units the cache served hold only their identities (ADR-0842). */
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
  fingerprint: RepositoryScanFingerprint | null;
  unstoredScanCaches: UnstoredPreparationCache[];
}> {
  const sourceUnitCache = new SourceUnitCache(await store.read("source-units"));
  const fileReadCache = new RepositoryFileReadCache(await store.read("file-reads"), Date.now);
  const scanned = await scanRepositoryKnowledgeFingerprinted(
    { ...input, fileReadCache },
    observations,
    sourceUnitCache,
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

/**
 * The stamps this preparation took before it read: stored knowledge from the recorder, a walked
 * publication from the scan's fingerprint, and any other publication from the recorder once it
 * observed the publications. A racy stamp vouches for nothing.
 */
function conceptReadStamps(
  root: string,
  recorder: QueryReadRecorder,
  walked: RepositoryScanFingerprint | null,
): ConceptReadStamps {
  return {
    concept: (file) => recorder.vouchedStamp(resolve(root, file)),
    publication: (path) => {
      const target = safePublicationPath(root, path);
      if (target === null) return undefined;
      // The walk keys a file by the path it joined onto the root, so this is the file at target.
      const file = walked?.files.get(path);
      if (file !== undefined) return file.racy ? undefined : { stamp: file.stamp, walked: true };
      const stamp = recorder.vouchedStamp(target);
      return stamp === undefined ? undefined : { stamp, walked: false };
    },
  };
}
