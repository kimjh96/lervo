import { serialize } from "node:v8";

import { sha256 } from "./integrity.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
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

const PREPARED_CORPUS_SCHEMA_VERSION = 1;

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
  /** The corpus entries in order, each keyed by a digest of its value. */
  entryKeys: string[];
}

function witnessOf(header: unknown, key: PreparedCorpusKey): PreparedCorpusWitness | null {
  const witness = header as Partial<PreparedCorpusWitness> | null | undefined;
  if (
    witness?.schemaVersion !== PREPARED_CORPUS_SCHEMA_VERSION ||
    witness.build !== key.build ||
    witness.inputs !== key.inputs ||
    witness.fingerprint === undefined ||
    witness.reads === undefined ||
    witness.corpus === undefined ||
    !Array.isArray(witness.entryKeys)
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
  const stored = new Map((await input.store.read("corpus"))?.entries ?? []);
  const entries: PreparedKnowledgeEntry[] = [];
  for (const key of witness.entryKeys) {
    const entry = stored.get(key);
    // A lost shard loses its entries; the corpus is then prepared again and stored whole.
    if (entry === undefined) return null;
    entries.push(entry as PreparedKnowledgeEntry);
  }
  return { ...witness.corpus, entries };
}

/**
 * The projections that record a freshly prepared corpus, or none when an input could not be
 * observed exactly: a racy file stamp, an unobservable stored read, or an unfingerprinted scan.
 * Entries go first, keyed by their own digest, so an edit stores again only the shards it moved;
 * the witness goes last and names them.
 */
export function preparedCorpusProjections(input: {
  key: PreparedCorpusKey;
  corpus: PreparedCorpus;
  fingerprint: RepositoryScanFingerprint | null;
  reads: KnowledgeReadObservation | null;
}): {
  corpus: [PreparationCacheName, KeyedPreparationProjection];
  witness: [PreparationCacheName, KeyedPreparationProjection];
} | null {
  const fingerprint =
    input.fingerprint === null ? null : storedRepositoryScanFingerprint(input.fingerprint);
  if (fingerprint === null || input.reads === null || !input.reads.exact) return null;
  const { entries, ...corpus } = input.corpus;
  const entryKeys = entries.map((entry) => sha256(serialize(entry)));
  // Equal entries share one stored value; the witness still names each of them in order.
  const keyed = new Map(entryKeys.map((key, index) => [key, entries[index]!]));
  const witness: PreparedCorpusWitness = {
    schemaVersion: PREPARED_CORPUS_SCHEMA_VERSION,
    ...input.key,
    fingerprint,
    reads: { directories: input.reads.directories, files: input.reads.files },
    corpus,
    entryKeys,
  };
  return {
    corpus: [
      "corpus",
      { header: { schemaVersion: PREPARED_CORPUS_SCHEMA_VERSION }, entries: [...keyed] },
    ],
    witness: ["corpus-witness", { header: witness, entries: [] }],
  };
}
