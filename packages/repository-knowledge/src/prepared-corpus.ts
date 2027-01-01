import type { CorpusScanFacts } from "./corpus-scan-facts.js";
import type { HeldScanPath } from "./found-scan-sources.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import { keptConceptReads } from "./prepared-concept-reads.js";
import { preparedKnowledgeEntry, type PreparedEntryJudgment } from "./prepared-entry.js";
import type { PreparedKnowledgeEntry, PreparedKnowledgeQueryData } from "./query-evaluation.js";
import {
  queryReadsHold,
  type KnowledgeReadObservation,
  type PreparedCorpusReads,
} from "./query-read-observation.js";
import { repositoryScanChanged, type RepositoryScanFingerprint } from "./scan-fingerprint.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { repositoryScanPathChanges, type FollowedScanChanges } from "./scan-path-changes.js";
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

const PREPARED_CORPUS_SCHEMA_VERSION = 7;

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

/** An observation as a witness keeps it: only a complete one is kept. */
type WitnessedReads = Pick<KnowledgeReadObservation, "directories" | "files">;

/**
 * Everything a corpus was read from (ADR-0837): the scan's fingerprint and the stored knowledge and
 * publications read beyond the walk, each observed before it was read, and what impact analysis
 * found in the evidence window (ADR-0840).
 */
interface PreparedCorpusWitness extends PreparedCorpusKey {
  schemaVersion: typeof PREPARED_CORPUS_SCHEMA_VERSION;
  fingerprint: StoredRepositoryScanFingerprint;
  reads: Record<keyof PreparedCorpusReads, WitnessedReads>;
  /** Null when impact analysis asked the evidence window nothing. */
  evidence: EvidenceConsultation | null;
  corpus: Omit<PreparedCorpus, "entries">;
  /** Every concept the preparation read, in order; the ones with a judgment are the entries. */
  entries: WitnessedEntry[];
  scanned: CorpusScanFacts;
}

/**
 * A concept as the witness names it: the key of its kept read, and the judgments made of its
 * publication. Null for one without a publication to search, such as a registered document that is
 * gone; it is named because the document may come back.
 */
export type WitnessedEntry = [read: string, judgment: PreparedEntryJudgment | null];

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
    witness.scanned === undefined ||
    !Array.isArray(witness.entries)
  )
    return null;
  return witness as PreparedCorpusWitness;
}

/**
 * A kept corpus of a repository where only files' bytes, which files there are, the revision, or
 * stored knowledge moved since (ADR-0990, ADR-1185, ADR-1209).
 */
export interface ChangedKeptCorpus extends Pick<
  PreparedCorpusWitness,
  "corpus" | "entries" | "reads" | "scanned"
> {
  changes: FollowedScanChanges;
  /** Whether stored knowledge, the document layout with it, is what the judgments were made from. */
  storedHolds: boolean;
  /** Whether the publications beyond the walk are the ones that were read. */
  publicationsHold: boolean;
  /** The paths the earlier scan had. */
  heldPaths: HeldScanPath[];
}

/**
 * What an earlier preparation's corpus is worth now: the corpus itself, when the same code and
 * inputs would read the same repository and stored knowledge again, or what moved since, when
 * nothing else did but files, publications, the revision, or stored knowledge; otherwise null. Only
 * the witness is read before the check passes, so a changed repository costs no entry reads.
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
  const { corpus, entries: witnessed, reads, scanned } = witness;
  const fingerprint = restoredRepositoryScanFingerprint(witness.fingerprint, input.policy);
  const [storedHolds, publicationsHold, changes] = await Promise.all([
    queryReadsHold(reads.stored, input.signal),
    queryReadsHold(reads.publications, input.signal),
    repositoryScanPathChanges({
      fingerprint,
      generatedPathsLeftOut: scanned.generatedPathsLeftOut,
      observations: input.observations,
      maxFiles: input.policy.limits.maxFiles,
      signal: input.signal,
    }),
  ]);
  if (changes === null) return null;
  if (
    repositoryScanChanged(changes) ||
    changes.paths !== null ||
    !publicationsHold ||
    !storedHolds
  ) {
    const heldPaths: HeldScanPath[] = [
      ...scanned.unfollowed,
      ...[...fingerprint.files.keys()].map((path) => ({ path, kind: "file" as const })),
    ];
    return {
      changed: {
        ...{ corpus, entries: witnessed, reads, scanned },
        ...{ changes, storedHolds, publicationsHold, heldPaths },
      },
    };
  }
  const kept = keptConceptReads(await input.store.read("corpus"), input.key);
  const entries: PreparedKnowledgeEntry[] = [];
  for (const [key, judgment] of witnessed) {
    if (judgment === null) continue;
    const read = kept.get(key);
    // A lost shard loses its reads; the corpus is then prepared again, reading only what it lost.
    if (read?.publication == null) return null;
    entries.push(
      preparedKnowledgeEntry({ ...read.publication.text, concept: read.concept }, judgment),
    );
  }
  return { unchanged: { ...corpus, entries } };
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
 * The witness of a freshly prepared corpus, or none when an input could not be observed: a stored
 * read or a scan without a fingerprint. A file whose stamp vouches for nothing yet is named with the
 * stamp of no file, so the next query reads it again and patches the rest (ADR-1209). It is stored
 * only after the concept reads it names.
 */
export function preparedCorpusWitness(input: {
  key: PreparedCorpusKey;
  corpus: PreparedCorpus;
  entries: WitnessedEntry[] | null;
  scanned: CorpusScanFacts;
  /** Every document the query asked for, also one it could not read. */
  askedPaths: readonly string[];
  fingerprint: RepositoryScanFingerprint | null;
  reads: PreparedCorpusReads | null;
  evidence: EvidenceConsultation | null;
}): [PreparationCacheName, KeyedPreparationProjection] | null {
  const { fingerprint, reads, entries } = input;
  if (fingerprint === null) return null;
  if (reads === null || !reads.stored.complete || !reads.publications.complete) return null;
  if (entries === null) return null;
  const witnessed = ({ directories, files }: KnowledgeReadObservation) => ({ directories, files });
  const { entries: _entries, ...corpus } = input.corpus;
  const witness: PreparedCorpusWitness = {
    schemaVersion: PREPARED_CORPUS_SCHEMA_VERSION,
    ...input.key,
    // A query reads a registered document even where its name alone decides it for the scan.
    fingerprint: storedRepositoryScanFingerprint(fingerprint, new Set(input.askedPaths)),
    reads: { stored: witnessed(reads.stored), publications: witnessed(reads.publications) },
    evidence: input.evidence,
    corpus,
    entries,
    scanned: input.scanned,
  };
  return ["corpus-witness", { header: witness, entries: [] }];
}
