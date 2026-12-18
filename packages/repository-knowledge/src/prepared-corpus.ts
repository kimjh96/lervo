import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import { keptConceptReads } from "./prepared-concept-reads.js";
import { preparedKnowledgeEntry, type PreparedEntryJudgment } from "./prepared-entry.js";
import type { PreparedKnowledgeEntry, PreparedKnowledgeQueryData } from "./query-evaluation.js";
import { queryReadsHold, type KnowledgeReadObservation } from "./query-read-observation.js";
import {
  repositoryScanFingerprintHolds,
  restoredRepositoryScanFingerprint,
  storedRepositoryScanFingerprint,
  type RepositoryScanFingerprint,
  type StoredRepositoryScanFingerprint,
} from "./scan-fingerprint.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import type {
  KeyedPreparationProjection,
  PreparationCacheName,
  RepositoryKnowledgePolicy,
} from "./types.js";

const PREPARED_CORPUS_SCHEMA_VERSION = 2;

/** What a query preparation derives from the repository and stored knowledge, before ranking. */
export type PreparedCorpus = Pick<
  PreparedKnowledgeQueryData,
  "coverage" | "skippedForBudget" | "retention" | "sourceSnapshotId" | "impactReportId" | "entries"
>;

/** The code and the values, apart from the repository, that a corpus was prepared under. */
export interface PreparedCorpusKey {
  build: string;
  /** The scan inputs digest: root, project, policy, generated paths, and supplemental sources. */
  inputs: string;
}

/**
 * Everything a corpus was read from (ADR-0837): the scan's fingerprint and the stored knowledge and
 * publications read beyond the walk, each observed before it was read.
 */
interface PreparedCorpusWitness extends PreparedCorpusKey {
  schemaVersion: typeof PREPARED_CORPUS_SCHEMA_VERSION;
  fingerprint: StoredRepositoryScanFingerprint;
  reads: Pick<KnowledgeReadObservation, "directories" | "files">;
  corpus: Omit<PreparedCorpus, "entries">;
  /**
   * The corpus entries in order: the key of the concept read that holds each one's concept and
   * publication text, and the judgments made of it.
   */
  entries: WitnessedEntry[];
}

/** An entry as the witness names it: the key of its kept concept read, and its judgments. */
export type WitnessedEntry = [read: string, judgment: PreparedEntryJudgment];

function witnessOf(header: unknown, key: PreparedCorpusKey): PreparedCorpusWitness | null {
  const witness = header as Partial<PreparedCorpusWitness> | null | undefined;
  if (
    witness?.schemaVersion !== PREPARED_CORPUS_SCHEMA_VERSION ||
    witness.build !== key.build ||
    witness.inputs !== key.inputs ||
    witness.fingerprint === undefined ||
    witness.reads === undefined ||
    witness.corpus === undefined ||
    !Array.isArray(witness.entries)
  )
    return null;
  return witness as PreparedCorpusWitness;
}

/**
 * The corpus an earlier preparation stored, when the same code and inputs would read the same
 * repository and stored knowledge again; otherwise null. Only the witness is read before the
 * check passes, so a changed repository costs no entry reads.
 */
export async function reusablePreparedCorpus(input: {
  store: PreparationCacheStore;
  key: PreparedCorpusKey;
  policy: RepositoryKnowledgePolicy;
  /** Where the check observes the repository, so a fresh scan after a miss reads it once. */
  observations: RepositoryScanObservations;
  signal?: AbortSignal;
}): Promise<PreparedCorpus | null> {
  const witness = witnessOf((await input.store.read("corpus-witness"))?.header, input.key);
  if (witness === null) return null;
  const [readsHold, scanHolds] = await Promise.all([
    queryReadsHold(witness.reads, input.signal),
    // A stored fingerprint names no racy file, so no content hash is ever asked for.
    repositoryScanFingerprintHolds(
      restoredRepositoryScanFingerprint(witness.fingerprint, input.policy),
      () => null,
      input.observations,
      input.signal,
    ),
  ]);
  if (!readsHold || !scanHolds) return null;
  const kept = keptConceptReads(await input.store.read("corpus"), input.key);
  const entries: PreparedKnowledgeEntry[] = [];
  for (const [key, judgment] of witness.entries) {
    const read = kept.get(key);
    // A lost shard loses its reads; the corpus is then prepared again, reading only what it lost.
    if (read?.publication == null) return null;
    entries.push(
      preparedKnowledgeEntry({ ...read.publication.text, concept: read.concept }, judgment),
    );
  }
  return { ...witness.corpus, entries };
}

/**
 * The witness of a freshly prepared corpus, or none when an input could not be observed exactly: a
 * racy file stamp, an unobservable stored read, an unfingerprinted scan, or an entry whose concept
 * read was not kept. It is stored only after the concept reads it names.
 */
export function preparedCorpusWitness(input: {
  key: PreparedCorpusKey;
  corpus: PreparedCorpus;
  /** Each entry's kept concept read, or undefined when it was not kept; in entry order. */
  entries: readonly [read: string | undefined, judgment: PreparedEntryJudgment][];
  fingerprint: RepositoryScanFingerprint | null;
  reads: KnowledgeReadObservation | null;
}): [PreparationCacheName, KeyedPreparationProjection] | null {
  const fingerprint =
    input.fingerprint === null ? null : storedRepositoryScanFingerprint(input.fingerprint);
  if (fingerprint === null || input.reads === null || !input.reads.exact) return null;
  const entries: WitnessedEntry[] = [];
  for (const [read, judgment] of input.entries) {
    if (read === undefined) return null;
    entries.push([read, judgment]);
  }
  const { entries: _entries, ...corpus } = input.corpus;
  const witness: PreparedCorpusWitness = {
    schemaVersion: PREPARED_CORPUS_SCHEMA_VERSION,
    ...input.key,
    fingerprint,
    reads: { directories: input.reads.directories, files: input.reads.files },
    corpus,
    entries,
  };
  return ["corpus-witness", { header: witness, entries: [] }];
}
