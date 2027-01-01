import { CorpusReadObserver } from "./corpus-read-observer.js";
import { type CorpusScanFacts } from "./corpus-scan-facts.js";
import { KeptScanIndex } from "./kept-scan-index.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import { PreparedConceptReads } from "./prepared-concept-reads.js";
import type { PreparedCorpus, PreparedCorpusKey, WitnessedEntry } from "./prepared-corpus.js";
import type { PreparedCorpusReads } from "./query-read-observation.js";
import type { RepositoryScanFingerprint } from "./scan-fingerprint.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { scanKeepingFileCaches } from "./scan-kept-files.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import { scanRepositoryKnowledge } from "./scanner.js";
import {
  type EvidenceConsultation,
  recordedEvidence,
  type SupplementalEvidenceUnits,
} from "./supplemental-evidence-units.js";
import type {
  KeyedPreparationProjection,
  PreparationCacheName,
  UnstoredPreparationCache,
} from "./types.js";
import { searchedCorpus } from "./searched-corpus.js";
import { scannedSources } from "./searched-sources.js";

/** A corpus prepared from the repository, with what it was read from and the caches it used. */
export interface FreshPreparedCorpus {
  corpus: PreparedCorpus;
  /** What the witness of the corpus names; null when no store keeps it. */
  witnessed: WitnessedEntry[] | null;
  /** What a patch of the corpus needs of the scan. */
  scanned: CorpusScanFacts;
  /** Every document the query asked for, also one it could not read. */
  askedPaths: readonly string[];
  /** The per-concept caches this preparation read and extended, in storing order. */
  caches: [PreparationCacheName, KeyedPreparationProjection | null | undefined][];
  /** Why a per-file cache, stored as soon as the scan ended, was not stored. */
  unstoredScanCaches: UnstoredPreparationCache[];
  /** Null when no witness may name the corpus: nothing keeps it, or an input was not observed. */
  fingerprint: RepositoryScanFingerprint | null;
  /** Null when no store keeps the corpus. */
  reads: PreparedCorpusReads | null;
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
  const observed = store === undefined ? undefined : new CorpusReadObserver(root);
  await observed?.storedKnowledge(signal);
  const { scan, fingerprint, unstoredScanCaches } =
    store === undefined
      ? {
          scan: await scanRepositoryKnowledge(input.scan),
          fingerprint: null,
          unstoredScanCaches: [],
        }
      : await scanKeepingFileCaches(input.scan, store, input.observations);
  const kept =
    input.store === undefined || observed === undefined
      ? undefined
      : new PreparedConceptReads(
          await input.store.cache.read("corpus"),
          input.store.key,
          observed.stamps(fingerprint),
        );
  const {
    corpus,
    witnessed,
    scanned: facts,
    everyDocumentRead,
    askedPaths,
  } = await searchedCorpus({
    scan: input.scan,
    searched: scannedSources(scan),
    fingerprint,
    evidence: evidence.evidence,
    ...(observed === undefined ? {} : { observed }),
    ...(kept === undefined ? {} : { kept }),
    ...(signal === undefined ? {} : { signal }),
  });
  return {
    corpus,
    witnessed,
    scanned: facts,
    askedPaths,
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
    fingerprint: everyDocumentRead ? fingerprint : null,
    reads: observed?.finish() ?? null,
    evidence: evidence.consulted(),
  };
}
