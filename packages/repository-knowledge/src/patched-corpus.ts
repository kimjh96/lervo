import { loadDecisionTaxonomy } from "@lervo/project";
import { CorpusReadObserver } from "./corpus-read-observer.js";
import { changedCorpusScanFacts } from "./corpus-scan-facts.js";
import { patchOrScan, replacedSources, type EditedSourcesInput } from "./edited-scan-sources.js";
import { foundSourceChanges } from "./found-scan-sources.js";
import { archiveScopes } from "./historical-documents.js";
import { analyzeRepositoryKnowledgeImpact } from "./impact.js";
import { KeptScanIndex, type ScanSourceChanges } from "./kept-scan-index.js";
import { loadClaimsByConcept } from "./linked-claims.js";
import { patchedConceptReads, type PatchedConcept } from "./patched-concept-reads.js";
import { movedVersions, patchedFreshness } from "./patched-freshness.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import {
  conceptReadsProjection,
  keptConceptReads,
  PreparedConceptReads,
} from "./prepared-concept-reads.js";
import type { ChangedKeptCorpus, PreparedCorpusKey, WitnessedEntry } from "./prepared-corpus.js";
import {
  judgedText,
  preparedEntryJudgment,
  preparedKnowledgeEntry,
  type PreparedEntryJudgment,
} from "./prepared-entry.js";
import { repositoryPublicationMessages } from "./publication-language.js";
import type { FreshPreparedCorpus } from "./query-corpus-preparation.js";
import type { PreparedKnowledgeEntry } from "./query-evaluation.js";
import type { PublicationText } from "./query-publications.js";
import { heldObservation, type PreparedCorpusReads } from "./query-read-observation.js";
import { repositoryScanFingerprintRacy } from "./scan-fingerprint.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import { searchedCorpus } from "./searched-corpus.js";
import { keptSources } from "./searched-sources.js";
import type { StoredConcept } from "./store-reader.js";
import { recordedEvidence, type SupplementalEvidenceUnits } from "./supplemental-evidence-units.js";
import type { StoppedPatchReadings } from "./stopped-patch-readings.js";
import type { KeyedPreparationProjection, KnowledgeFreshness } from "./types.js";
import { reportedUnsearchedDocuments } from "./unsearched-documents.js";

interface PatchInput extends Omit<EditedSourcesInput, "changes" | "readings"> {
  kept: ChangedKeptCorpus;
  readings: StoppedPatchReadings;
  store: { cache: PreparationCacheStore; key: PreparedCorpusKey };
  evidence?: SupplementalEvidenceUnits;
}

/**
 * The corpus a full preparation would make of a repository where only files, the revision, or
 * stored knowledge moved since the kept one. Files that were edited (ADR-0990) or came (ADR-1185)
 * are read and their entries made again, and every other entry is judged again only where it cites a
 * unit that moved. Once stored knowledge moved, every entry is judged again, from the sources of the
 * kept scan with these files in place (ADR-1209).
 *
 * Null when a change may decide more than that, or an input could not be read or judged.
 */
export async function patchedPreparedCorpus(
  input: PatchInput,
): Promise<FreshPreparedCorpus | null> {
  return patchOrScan(input.signal, () => patched(input));
}

async function patched(input: PatchInput): Promise<FreshPreparedCorpus | null> {
  const { scan, store, kept, signal } = input;
  const { changes } = kept;
  const index = KeptScanIndex.restored(
    await store.cache.read("scan-index"),
    kept.corpus.sourceSnapshotId,
  );
  if (index === null) return null;
  await input.readings.load();
  const moved = await sourceChanges(input, index);
  if (moved === null) return null;
  signal?.throwIfAborted();
  const next = index.changed(moved);
  if (next === null || next.textBytes > scan.policy.limits.maxTotalBytes) return null;
  if (!kept.storedHolds) return judgedAgain(input, next);
  const reads = keptConceptReads(await store.cache.read("corpus"), store.key);
  const now = await patchedConceptReads({
    ...{ scan, kept, reads, index },
    ...moved,
    ...(signal === undefined ? {} : { signal }),
  });
  if (now === null) return null;
  signal?.throwIfAborted();

  const evidence = recordedEvidence(input.evidence);
  const impact = await analyzeRepositoryKnowledgeImpact({
    repositoryRoot: scan.repositoryRoot,
    scan: {
      projectId: scan.projectId,
      snapshotId: next.snapshotId,
      coverage: kept.corpus.coverage,
      skippedForBudget: kept.corpus.skippedForBudget,
      // An index is kept only of a scan without an observed-only source.
      sources: [],
      units: next.units(),
    },
    evidence: evidence.evidence,
  });
  signal?.throwIfAborted();
  const freshnessOf = await patchedFreshness({
    root: scan.repositoryRoot,
    entries: now.concepts
      .filter(({ read }) => read.publication !== null)
      .map(({ read, judgment }) => ({
        concept: read.concept,
        stored: judgment?.freshness ?? null,
      })),
    judged: new Map(
      impact.items
        .filter((item) => item.subjectKind === "concept")
        .map((item) => [item.subjectId, item.freshness]),
    ),
    moved: movedVersions(index, moved),
    next,
  });
  const judgmentOf = await patchedJudgments(scan, now.concepts, freshnessOf);

  const { projection, keys } = conceptReadsProjection(now.concepts, store.key);
  const witnessed: WitnessedEntry[] = [];
  const entries: PreparedKnowledgeEntry[] = [];
  for (const [position, concept] of now.concepts.entries()) {
    const { read } = concept;
    if (read.publication === null) {
      witnessed.push([keys[position]!, null]);
      continue;
    }
    const publication = { ...read.publication.text, concept: read.concept };
    const judgment = judgmentOf(concept, publication);
    witnessed.push([keys[position]!, judgment]);
    entries.push(preparedKnowledgeEntry(publication, judgment));
  }
  const scanned = changedCorpusScanFacts(kept.scanned, moved);
  return patchedPreparation({
    corpus: {
      ...kept.corpus,
      unsearchedDocuments: reportedUnsearchedDocuments(scanned.unsearched),
      sourceSnapshotId: next.snapshotId,
      impactReportId: impact.reportId,
      entries,
    },
    witnessed,
    scanned,
    askedPaths: now.concepts.map(({ read }) => read.concept.path),
    fingerprint: changes.fingerprint,
    reads: { stored: heldObservation(kept.reads.stored), publications: now.publications },
    evidence: evidence.consulted(),
    ...{ projection, next },
  });
}

/** The corpus of the sources in `next` and the stored knowledge as it is now. */
async function judgedAgain(
  { scan, store, kept, signal, evidence: window }: PatchInput,
  next: KeptScanIndex,
): Promise<FreshPreparedCorpus> {
  const { fingerprint } = kept.changes;
  const { coverage, skippedForBudget, retention } = kept.corpus;
  const { generatedPathsLeftOut } = kept.scanned;
  const observed = new CorpusReadObserver(scan.repositoryRoot);
  await observed.storedKnowledge(signal);
  const reads = new PreparedConceptReads(
    await store.cache.read("corpus"),
    store.key,
    observed.stamps(fingerprint),
  );
  const evidence = recordedEvidence(window);
  const { corpus, witnessed, scanned, everyDocumentRead, askedPaths } = await searchedCorpus({
    scan,
    searched: keptSources(next, {
      ...{ projectId: scan.projectId, coverage, skippedForBudget, retention },
      generatedPathsLeftOut,
    }),
    evidence: evidence.evidence,
    ...{ fingerprint, observed, kept: reads },
    ...(signal === undefined ? {} : { signal }),
  });
  return patchedPreparation({
    ...{ corpus, witnessed, scanned, askedPaths, next },
    fingerprint: everyDocumentRead ? fingerprint : null,
    reads: observed.finish(),
    evidence: evidence.consulted(),
    projection: reads.snapshot(),
  });
}

/**
 * A patched corpus with what is stored of it. While the stamp of a file of the walk vouches for
 * nothing, or an input was not read, the kept corpus and its witness both stay and the next query
 * patches them: from them a new image is a file that came, which a patch follows, and from a corpus
 * that has it, it would be an edit that a full scan has to judge (ADR-1174).
 */
function patchedPreparation({
  projection,
  next,
  fingerprint,
  reads,
  ...patched
}: Omit<FreshPreparedCorpus, "caches" | "unstoredScanCaches" | "reads"> & {
  reads: PreparedCorpusReads;
  /** The concept reads the corpus was made of. */
  projection: KeyedPreparationProjection;
  next: KeptScanIndex;
}): FreshPreparedCorpus {
  const vouched =
    fingerprint !== null &&
    !repositoryScanFingerprintRacy(fingerprint) &&
    reads.stored.complete &&
    reads.publications.complete;
  return {
    ...patched,
    reads,
    caches: vouched
      ? [
          ["corpus", projection],
          ["scan-index", next.projection()],
        ]
      : [],
    unstoredScanCaches: [],
    fingerprint: vouched ? fingerprint : null,
  };
}

/** The sources that were edited or came, as a scan reads them now, and the paths that went. */
async function sourceChanges(
  input: PatchInput,
  index: KeptScanIndex,
): Promise<ScanSourceChanges | null> {
  const { scan, kept, readings } = input;
  const { changes, scanned, heldPaths } = kept;
  const edited = await replacedSources({ ...input, changes }, index);
  if (edited === null) return null;
  const { generatedPathsLeftOut } = scanned;
  const found = await foundSourceChanges({
    ...{ scan, changes, readings, generatedPathsLeftOut },
    held: heldPaths,
  });
  return found === null ? null : { placed: [...edited, ...found.placed], gone: found.gone };
}

/**
 * Judges a concept's publication. A judgment that was kept holds but for the concept's freshness and
 * what a text that was read again decides, since its linked claims did not move; a publication the
 * kept corpus did not have is judged whole.
 */
async function patchedJudgments(
  scan: RepositoryKnowledgeScanInput,
  concepts: readonly PatchedConcept[],
  freshnessOf: (concept: StoredConcept, stored: KnowledgeFreshness | null) => KnowledgeFreshness,
): Promise<
  (
    concept: PatchedConcept,
    publication: PublicationText & { concept: StoredConcept },
  ) => PreparedEntryJudgment
> {
  const { language } = scan.policy.publication;
  const textContext = {
    archiveScopes: archiveScopes(await loadDecisionTaxonomy(scan.repositoryRoot)),
    titles: { language, fallback: repositoryPublicationMessages(language).sourceTitleFallback },
  };
  const joined = concepts.some(
    ({ judgment, read }) => judgment === null && read.publication !== null,
  );
  const claims = joined ? await loadClaimsByConcept(scan.repositoryRoot) : null;
  return ({ key, judgment }, publication) => {
    const { concept } = publication;
    const freshness = freshnessOf(concept, judgment?.freshness ?? null);
    if (judgment === null)
      return preparedEntryJudgment(publication, {
        ...textContext,
        freshness,
        linkedClaims: claims?.get(concept.conceptId) ?? [],
      });
    return {
      ...judgment,
      ...(key === undefined ? judgedText(publication, textContext) : {}),
      freshness,
    };
  };
}
