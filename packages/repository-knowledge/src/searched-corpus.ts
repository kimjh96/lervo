import { loadDecisionTaxonomy } from "@lervo/project";

import { citedFreshness } from "./concept-freshness.js";
import { corpusScanFacts, type CorpusScanFacts } from "./corpus-scan-facts.js";
import type { CorpusReadObserver } from "./corpus-read-observer.js";
import { currentDocumentConcepts } from "./current-document-concepts.js";
import { archiveScopes } from "./historical-documents.js";
import { analyzeRepositoryKnowledgeImpact, type EvidenceOutsideScan } from "./impact.js";
import { loadClaimsByConcept } from "./linked-claims.js";
import type { PreparedConceptReads, ReadConcept } from "./prepared-concept-reads.js";
import type { PreparedCorpus, WitnessedEntry } from "./prepared-corpus.js";
import {
  preparedEntryJudgment,
  preparedKnowledgeEntry,
  type PreparedEntryJudgment,
} from "./prepared-entry.js";
import { repositoryPublicationMessages } from "./publication-language.js";
import { readKnowledgeQueryPublications } from "./query-publications.js";
import type { RepositoryScanFingerprint } from "./scan-fingerprint.js";
import { observedOnlySource } from "./scan-retention.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import type { SearchedSources } from "./searched-sources.js";
import { loadStoredBundleSnapshots, loadStoredConcepts } from "./store-reader.js";
import { reportedUnsearchedDocuments, unsearchedDocuments } from "./unsearched-documents.js";

/** A corpus made of a repository's sources and its stored knowledge. */
export interface SearchedCorpus {
  corpus: PreparedCorpus;
  /** What the witness of the corpus names; null when no store keeps it. */
  witnessed: WitnessedEntry[] | null;
  /** What a patch of the corpus needs of the scan. */
  scanned: CorpusScanFacts;
  /** Whether each current document could be read, so that no witness keeps the absence of one. */
  everyDocumentRead: boolean;
  /** Every document the query asked for, also one it could not read. */
  askedPaths: readonly string[];
}

/**
 * Reads the stored knowledge as it is now and judges every concept a query searches. Only what
 * `kept` cannot vouch for is read: a concept file or a walked publication whose stamp still stands
 * for the bytes an earlier query read is not read again (pli_6dcbd9c3).
 */
export async function searchedCorpus(input: {
  scan: RepositoryKnowledgeScanInput;
  searched: SearchedSources;
  /** What the walk read, when it can be observed again. */
  fingerprint: RepositoryScanFingerprint | null;
  evidence: EvidenceOutsideScan;
  /** Both absent when no store keeps the corpus. The stored knowledge was observed already. */
  observed?: CorpusReadObserver;
  kept?: PreparedConceptReads;
  signal?: AbortSignal;
}): Promise<SearchedCorpus> {
  const { searched, fingerprint, evidence, observed, kept, signal } = input;
  const root = input.scan.repositoryRoot;
  const bundleSnapshots = await loadStoredBundleSnapshots(root);
  const impact = await analyzeRepositoryKnowledgeImpact({
    repositoryRoot: root,
    scan: searched,
    evidence,
  });
  signal?.throwIfAborted();
  const conceptImpact = new Map(
    impact.items
      .filter((item) => item.subjectKind === "concept")
      .map((item) => [item.subjectId, item.freshness]),
  );
  const claimsByConcept = await loadClaimsByConcept(root);
  const archiveScopePaths = archiveScopes(await loadDecisionTaxonomy(root).catch(() => null));
  const storedConcepts = await loadStoredConcepts(
    root,
    undefined,
    signal,
    kept === undefined ? undefined : { known: (file) => kept.concept(file) },
  );
  signal?.throwIfAborted();
  const { language } = input.scan.policy.publication;
  const titles = {
    language,
    fallback: repositoryPublicationMessages(language).sourceTitleFallback,
  };
  const { concepts, yieldedConceptIds } = currentDocumentConcepts({
    searched,
    stored: storedConcepts,
    language,
    fallbackTitle: titles.fallback,
  });
  // A publication whose source text was not retained is not reread for the query either.
  const skippedPaths = new Set(searched.sources.filter(observedOnlySource).map((s) => s.path));
  const read = concepts.filter(
    (stored) => stored.value === null || !skippedPaths.has(stored.value.path),
  );
  const askedPaths = read.flatMap(({ value }) => (value === null ? [] : [value.path]));
  if (fingerprint !== null) await observed?.publications(askedPaths, fingerprint, signal);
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
  const unsearched = unsearchedDocuments(searched.sources, currentUnread(searched, unread));
  const currentUnits = searched.heldVersions(
    new Set(publications.flatMap(({ concept }) => concept.sourceUnitVersionIds)),
  );
  const currentPublication = searched.publicationSnapshotId();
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
      coverage: searched.coverage,
      skippedForBudget: searched.skippedForBudget,
      retention: searched.retention,
      unsearchedDocuments: reportedUnsearchedDocuments(unsearched),
      sourceSnapshotId: searched.snapshotId,
      impactReportId: impact.reportId,
      entries: judged.map(({ publication, judgment }) =>
        preparedKnowledgeEntry(publication, judgment),
      ),
    },
    witnessed:
      kept === undefined
        ? null
        : witnessedEntries(
            concepts,
            kept,
            new Map(judged.map(({ publication, judgment }) => [publication.file, judgment])),
          ),
    scanned: corpusScanFacts(searched, { unsearched, yieldedConceptIds }),
    everyDocumentRead: !unsearched.some(({ reason }) => reason === "unreadable"),
    askedPaths,
  };
}

/** Every concept as the witness names it: with its judgment when it is an entry of the corpus. */
function witnessedEntries(
  concepts: readonly ReadConcept[],
  kept: PreparedConceptReads,
  judgments: ReadonlyMap<string, PreparedEntryJudgment>,
): WitnessedEntry[] {
  const entries: WitnessedEntry[] = [];
  for (const { file, value } of concepts) {
    // A concept file that holds no concept decided nothing but this.
    if (value === null) continue;
    entries.push([kept.keyOf(file), judgments.get(file) ?? null]);
  }
  return entries;
}

/** The unread publications that the scan holds as current sources. */
function currentUnread(
  { sources }: Pick<SearchedSources, "sources">,
  unread: readonly string[],
): ReadonlySet<string> {
  if (unread.length === 0) return new Set();
  const failed = new Set(unread);
  return new Set(
    sources
      .filter((source) => source.status === "included" && failed.has(source.path))
      .map((source) => source.path),
  );
}
