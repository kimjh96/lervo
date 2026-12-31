import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import { keptConceptReads } from "./prepared-concept-reads.js";
import { preparedKnowledgeEntry, type PreparedEntryJudgment } from "./prepared-entry.js";
import type { PreparedKnowledgeEntry, PreparedKnowledgeQueryData } from "./query-evaluation.js";
import { queryReadsHold, type KnowledgeReadObservation } from "./query-read-observation.js";
import {
  repositoryScanChanged,
  repositoryScanFingerprintChanges,
  repositoryScanFingerprintRacy,
  type RepositoryScanChanges,
  type RepositoryScanFingerprint,
} from "./scan-fingerprint.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import {
  restoredRepositoryScanFingerprint,
  storedRepositoryScanFingerprint,
  type StoredRepositoryScanFingerprint,
} from "./stored-scan-fingerprint.js";
import type {
  EvidenceConsultation,
  SupplementalEvidenceUnits,
} from "./supplemental-evidence-units.js";
import type {
  KeyedPreparationProjection,
  PreparationCacheName,
  RepositoryKnowledgePolicy,
} from "./types.js";

const PREPARED_CORPUS_SCHEMA_VERSION = 5;

/** What a query preparation derives from the repository and stored knowledge, before ranking. */
export type PreparedCorpus = Pick<
  PreparedKnowledgeQueryData,
  | "coverage"
  | "skippedForBudget"
  | "retention"
  | "unsearchedDocuments"
  | "sourceSnapshotId"
  | "impactReportId"
  | "entries"
>;

/** The code and the values, apart from the repository, that a corpus was prepared under. */
export interface PreparedCorpusKey {
  build: string;
  /** The scan inputs digest: root, project, policy, and generated paths; never the evidence. */
  inputs: string;
}

/**
 * Everything a corpus was read from (ADR-0837): the scan's fingerprint and the stored knowledge and
 * publications read beyond the walk, each observed before it was read, and what impact analysis
 * found in the evidence window (ADR-0840).
 */
interface PreparedCorpusWitness extends PreparedCorpusKey {
  schemaVersion: typeof PREPARED_CORPUS_SCHEMA_VERSION;
  fingerprint: StoredRepositoryScanFingerprint;
  reads: Pick<KnowledgeReadObservation, "directories" | "files">;
  /** Null when impact analysis asked the evidence window nothing. */
  evidence: EvidenceConsultation | null;
  corpus: Omit<PreparedCorpus, "entries">;
  /**
   * The corpus entries in order: the key of the concept read that holds each one's concept and
   * publication text, and the judgments made of it.
   */
  entries: WitnessedEntry[];
}

/** An entry as the witness names it: the key of its kept concept read, and its judgments. */
export type WitnessedEntry = [read: string, judgment: PreparedEntryJudgment];

/** A stored evidence consultation that can be compared again, or null for none asked. */
function consultationShaped(value: unknown): value is EvidenceConsultation | null {
  if (value === null) return true;
  const consulted = value as Partial<EvidenceConsultation> | undefined;
  const ids = (list: unknown) => Array.isArray(list) && list.every((id) => typeof id === "string");
  return [consulted?.asked, consulted?.held].every(
    (side) => ids(side?.versionIds) && ids(side?.unitIds),
  );
}

function witnessOf(header: unknown, key: PreparedCorpusKey): PreparedCorpusWitness | null {
  const witness = header as Partial<PreparedCorpusWitness> | null | undefined;
  if (
    witness?.schemaVersion !== PREPARED_CORPUS_SCHEMA_VERSION ||
    witness.build !== key.build ||
    witness.inputs !== key.inputs ||
    witness.fingerprint === undefined ||
    witness.reads === undefined ||
    !consultationShaped(witness.evidence) ||
    witness.corpus === undefined ||
    !Array.isArray(witness.entries)
  )
    return null;
  return witness as PreparedCorpusWitness;
}

/** A kept corpus of a repository where only files' bytes or the revision moved since (ADR-0990). */
export interface ChangedKeptCorpus extends Pick<
  PreparedCorpusWitness,
  "corpus" | "entries" | "reads"
> {
  changes: RepositoryScanChanges;
}

/**
 * What an earlier preparation's corpus is worth now: the corpus itself, when the same code and
 * inputs would read the same repository and stored knowledge again, or what moved since, when
 * nothing but included files' bytes or the revision did; otherwise null. Only the witness is read
 * before the check passes, so a changed repository costs no entry reads.
 */
export async function keptPreparedCorpus(input: {
  store: PreparationCacheStore;
  key: PreparedCorpusKey;
  policy: RepositoryKnowledgePolicy;
  /** Where the check observes the repository, so a fresh scan after a miss reads it once. */
  observations: RepositoryScanObservations;
  /** The evidence window this query reads; without it the window holds nothing. */
  evidence?: SupplementalEvidenceUnits;
  signal?: AbortSignal;
}): Promise<{ unchanged: PreparedCorpus } | { changed: ChangedKeptCorpus } | null> {
  const witness = witnessOf((await input.store.read("corpus-witness"))?.header, input.key);
  if (witness === null || !evidenceHolds(witness.evidence, input.evidence)) return null;
  const [readsHold, changes] = await Promise.all([
    queryReadsHold(witness.reads, input.signal),
    // This witness names no racy file, so no bytes are ever judged.
    repositoryScanFingerprintChanges(
      restoredRepositoryScanFingerprint(witness.fingerprint, input.policy),
      () => false,
      input.observations,
      input.signal,
    ),
  ]);
  if (!readsHold || changes === null) return null;
  if (repositoryScanChanged(changes)) {
    const { corpus, entries, reads } = witness;
    return { changed: { corpus, entries, reads, changes } };
  }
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
  return { unchanged: { ...witness.corpus, entries } };
}

/**
 * The window holds of what the corpus's impact analysis asked exactly what it held then. Nothing
 * asked needs no window, so a moved window keeps a corpus whose claims cite no evidence.
 */
function evidenceHolds(
  consulted: EvidenceConsultation | null,
  evidence: SupplementalEvidenceUnits | undefined,
): boolean {
  if (consulted === null) return true;
  if (evidence !== undefined) return evidence.holdsAsBefore(consulted);
  return consulted.held.versionIds.length === 0 && consulted.held.unitIds.length === 0;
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
  evidence: EvidenceConsultation | null;
}): [PreparationCacheName, KeyedPreparationProjection] | null {
  const { fingerprint } = input;
  if (fingerprint === null || repositoryScanFingerprintRacy(fingerprint)) return null;
  if (input.reads === null || !input.reads.exact) return null;
  const entries: WitnessedEntry[] = [];
  for (const [read, judgment] of input.entries) {
    if (read === undefined) return null;
    entries.push([read, judgment]);
  }
  const { entries: _entries, ...corpus } = input.corpus;
  const witness: PreparedCorpusWitness = {
    schemaVersion: PREPARED_CORPUS_SCHEMA_VERSION,
    ...input.key,
    fingerprint: storedRepositoryScanFingerprint(fingerprint),
    reads: { directories: input.reads.directories, files: input.reads.files },
    evidence: input.evidence,
    corpus,
    entries,
  };
  return ["corpus-witness", { header: witness, entries: [] }];
}
