import { loadDecisionTaxonomy } from "@lervo/project";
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
import { conceptReadsProjection, keptConceptReads } from "./prepared-concept-reads.js";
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
import { repositoryScanFingerprintRacy } from "./scan-fingerprint.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import type { StoredConcept } from "./store-reader.js";
import { recordedEvidence, type SupplementalEvidenceUnits } from "./supplemental-evidence-units.js";
import type { StoppedPatchReadings } from "./stopped-patch-readings.js";
import type { KnowledgeFreshness } from "./types.js";
import { reportedUnsearchedDocuments } from "./unsearched-documents.js";

interface PatchInput extends Omit<EditedSourcesInput, "changes" | "readings"> {
  kept: ChangedKeptCorpus;
  readings: StoppedPatchReadings;
  store: { cache: PreparationCacheStore; key: PreparedCorpusKey };
  evidence?: SupplementalEvidenceUnits;
}

/**
 * The corpus a full preparation would make of a repository where only files or the revision moved
 * since the kept one: files were edited (ADR-0990), or came and went (ADR-1185). The edited and new
 * files are read and their entries made again, and every other entry is judged again only where it
 * cites a unit that moved.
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
  // What no stamp vouches for leaves no witness, so the kept corpus and its witness both stay.
  const vouched = now.publications.exact && !repositoryScanFingerprintRacy(changes.fingerprint);
  return {
    corpus: {
      ...kept.corpus,
      unsearchedDocuments: reportedUnsearchedDocuments(scanned.unsearched),
      sourceSnapshotId: next.snapshotId,
      impactReportId: impact.reportId,
      entries,
    },
    witnessed,
    scanned,
    caches: vouched
      ? [
          ["corpus", projection],
          ["scan-index", next.projection()],
        ]
      : [],
    unstoredScanCaches: [],
    fingerprint: changes.fingerprint,
    reads: { stored: { ...kept.reads.stored, exact: true }, publications: now.publications },
    evidence: evidence.consulted(),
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
