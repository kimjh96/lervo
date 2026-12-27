import { sep } from "node:path";

import { loadDecisionTaxonomy } from "@lervo/project";
import { citedFreshness } from "./concept-freshness.js";
import { derivedDocumentConcept } from "./current-document-concepts.js";
import { fileStamp } from "./file-stamp.js";
import { archiveScopes } from "./historical-documents.js";
import { analyzeRepositoryKnowledgeImpact } from "./impact.js";
import { KeptScanIndex, type ReplacedScanSource } from "./kept-scan-index.js";
import { assertMovedSourceBindings } from "./moved-source-bindings.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import {
  keptConceptReads,
  replacedConceptReads,
  type KeptConceptRead,
} from "./prepared-concept-reads.js";
import type { ChangedKeptCorpus, PreparedCorpusKey } from "./prepared-corpus.js";
import {
  judgedText,
  preparedKnowledgeEntry,
  type PreparedEntryJudgment,
} from "./prepared-entry.js";
import { repositoryPublicationMessages } from "./publication-language.js";
import type { FreshPreparedCorpus } from "./query-corpus-preparation.js";
import type { PreparedKnowledgeEntry } from "./query-evaluation.js";
import { readKnowledgeQueryPublications } from "./query-publications.js";
import { repositoryScanFingerprintRacy } from "./scan-fingerprint.js";
import { gitRevisionSource, type RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import {
  readRepositoryFile,
  repositoryFileSource,
  repositoryFileVerdict,
} from "./scanner-file-source.js";
import { memoizedScanUnits, unitSource } from "./scanner-units.js";
import type { StoppedPatchReadings } from "./stopped-patch-readings.js";
import { loadStoredBundleSnapshots, type StoredConcept } from "./store-reader.js";
import {
  beginsWithHeaderLine,
  holdsPublicationPage,
  structuralPublicationHeader,
} from "./structural-publication-ownership.js";
import { recordedEvidence, type SupplementalEvidenceUnits } from "./supplemental-evidence-units.js";
import type { KnowledgeFreshness, RepositorySource } from "./types.js";
import { walkedFileSource } from "./walked-file-source.js";

interface PatchInput {
  scan: RepositoryKnowledgeScanInput;
  store: { cache: PreparationCacheStore; key: PreparedCorpusKey };
  kept: ChangedKeptCorpus;
  /** What stopped patches finished; the caller keeps them when this one is stopped too. */
  readings: StoppedPatchReadings;
  evidence?: SupplementalEvidenceUnits;
  signal?: AbortSignal;
}

/**
 * The corpus a full preparation would make of a repository where only the bytes of files it
 * already included, or its revision, moved since the kept one (ADR-0990): the edited files are read
 * and their entries made again, and every other entry is judged again only where it cites a unit
 * that moved.
 *
 * Null when the edit may change more than that. A failure to read or judge an input is null too:
 * the full preparation that follows reads the same inputs, meets the same failure, and reports it.
 */
export async function patchedPreparedCorpus(
  input: PatchInput,
): Promise<FreshPreparedCorpus | null> {
  try {
    return await patched(input);
  } catch (error) {
    if (input.signal?.aborted === true) throw input.signal.reason;
    if (codedFailure(error)) return null;
    throw error;
  }
}

/** A failure this package or the filesystem names; anything else is a defect of the patch. */
function codedFailure(error: unknown): boolean {
  return error instanceof Error && "code" in error;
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
  const replacements = await replacedSources(input, index);
  if (replacements === null) return null;
  signal?.throwIfAborted();
  const next = index.replacing(replacements);
  if (next === null || next.textBytes > scan.policy.limits.maxTotalBytes) return null;
  const reads = keptConceptReads(await store.cache.read("corpus"), store.key);
  const edited = await editedConceptReads(input, reads, replacements);
  if (edited === null) return null;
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
  const freshnessOf = await editedFreshness({
    root: scan.repositoryRoot,
    entries: kept.entries.flatMap(([key, { freshness }]) => {
      const read = edited.get(key) ?? reads.get(key);
      return read === undefined ? [] : [{ concept: read.concept, stored: freshness }];
    }),
    judged: new Map(
      impact.items
        .filter((item) => item.subjectKind === "concept")
        .map((item) => [item.subjectId, item.freshness]),
    ),
    moved: movedVersions(index, replacements),
    next,
  });
  const textContext = await judgedTextContext(scan);

  const { projection, keys } = replacedConceptReads(reads, edited, store.key);
  const witnessed: [string, PreparedEntryJudgment][] = [];
  const entries: PreparedKnowledgeEntry[] = [];
  for (const [key, stored] of kept.entries) {
    const read = edited.get(key) ?? reads.get(key);
    if (read?.publication == null) return null;
    const publication = { ...read.publication.text, concept: read.concept };
    const freshness = freshnessOf(read.concept, stored.freshness);
    const judgment = {
      ...stored,
      ...(edited.has(key) ? judgedText(publication, textContext) : {}),
      freshness,
    };
    witnessed.push([keys.get(key) ?? key, judgment]);
    entries.push(preparedKnowledgeEntry(publication, judgment));
  }
  return {
    corpus: {
      ...kept.corpus,
      sourceSnapshotId: next.snapshotId,
      impactReportId: impact.reportId,
      entries,
    },
    witnessed,
    // A racy file leaves no witness, so the kept corpus and the witness that names it both stay.
    caches: repositoryScanFingerprintRacy(changes.fingerprint)
      ? []
      : [
          ["corpus", projection],
          ["scan-index", next.projection()],
        ],
    unstoredScanCaches: [],
    fingerprint: changes.fingerprint,
    reads: { ...kept.reads, exact: true },
    evidence: evidence.consulted(),
  };
}

/** Text a scan includes and extracts as it is, not a resource or a file it only lists. */
function ordinaryText(source: RepositorySource | null): source is RepositorySource {
  return source?.status === "included" && source.reason === undefined;
}

/** An edited file a patch may read: its source before its bytes are known, and its stamp. */
interface EditedFile {
  path: string;
  absolute: string;
  stamp: string;
  unread: RepositorySource;
}

/**
 * The edited files, when all that is known before a read lets a patch replace every one of them;
 * null when a file was anything but included text, belongs to a verified skill package, or is
 * decided by its path or size. A patch asks this first, so it declines before it paid for a read.
 */
function readableEdits(
  { scan, kept: { changes } }: PatchInput,
  index: KeptScanIndex,
): EditedFile[] | null {
  const packages = [...changes.fingerprint.skillPackages.keys()].map((path) => `${path}${sep}`);
  const edits: EditedFile[] = [];
  for (const { path, absolute, stats } of changes.files) {
    if (packages.some((directory) => absolute.startsWith(directory))) return null;
    if (!ordinaryText(index.source(path))) return null;
    const walked = walkedFileSource({
      projectId: scan.projectId,
      path,
      identityPath: changes.lineages.identityPathByCurrentPath.get(path),
      byteCount: Number(stats.size),
      limits: scan.policy.limits,
    });
    if ("decided" in walked) return null;
    edits.push({ path, absolute, stamp: fileStamp(stats), unread: walked.unread });
  }
  return edits;
}

/**
 * Each edited file, and a moved revision, as a scan reads them now; null when one of them cannot be
 * replaced, or a file is no longer included text or changed since its stat. Each file is finished
 * before the next is read, so a patch that stops leaves the files it finished.
 */
async function replacedSources(
  input: PatchInput,
  index: KeptScanIndex,
): Promise<ReplacedScanSource[] | null> {
  const { scan, readings, signal } = input;
  const { changes } = input.kept;
  const extract = memoizedScanUnits.begin(scan);
  const extracted = (source: RepositorySource): ReplacedScanSource | null =>
    unitSource(source) && source.content !== undefined
      ? { source, units: extract({ ...source, content: source.content }) }
      : null;
  const edits = readableEdits(input, index);
  if (edits === null) return null;
  const revision: ReplacedScanSource[] = [];
  if (changes.revision !== null) {
    const { before, now } = changes.revision;
    if (before.status !== "observed" || now.status !== "observed") return null;
    const replacement = extracted(gitRevisionSource(scan.projectId, now));
    if (replacement === null) return null;
    revision.push(replacement);
  }
  const replacements: ReplacedScanSource[] = [];
  for (const { path, absolute, stamp, unread } of edits) {
    signal?.throwIfAborted();
    const finished = readings.finished(unread, stamp);
    if (finished !== null) {
      const { units, ...verdict } = finished;
      replacements.push({
        source: repositoryFileSource(unread, { ...verdict, notText: null }),
        units,
      });
      continue;
    }
    const { reading, stats: read } = await readRepositoryFile(absolute, unread);
    if (fileStamp(read) !== stamp || reading.content === null) return null;
    const source = repositoryFileSource(unread, repositoryFileVerdict(reading), reading.content);
    if (!ordinaryText(source)) return null;
    // An edit that puts the generated header on a page takes the page out of the scan.
    if (
      holdsPublicationPage(path, scan.policy.publicationRoot) &&
      beginsWithHeaderLine(Buffer.from(reading.content), structuralPublicationHeader)
    )
      return null;
    const replacement = extracted(source);
    if (replacement === null) return null;
    // A racy stamp may hide a later edit of the same size, so it vouches for no reading.
    if (changes.fingerprint.files.get(path)?.racy === false)
      readings.record({ ...source, contentHash: reading.contentHash }, stamp, replacement.units);
    replacements.push(replacement);
  }
  replacements.push(...revision);
  assertMovedSourceBindings(
    changes.lineages.records,
    replacements.map(({ source }) => source),
    replacements.flatMap(({ units }) => units),
  );
  return replacements;
}

/** The unit versions that left the scan with the edit, and those that joined it. */
function movedVersions(
  index: KeptScanIndex,
  replacements: readonly ReplacedScanSource[],
): { left: ReadonlySet<string>; joined: ReadonlySet<string> } {
  const earlier = index.versionsOf(replacements.map(({ source }) => source.path));
  const current = new Set(
    replacements.flatMap(({ units }) => units.map((unit) => unit.unitVersionId)),
  );
  return {
    left: new Set([...earlier].filter((id) => !current.has(id))),
    joined: new Set([...current].filter((id) => !earlier.has(id))),
  };
}

/**
 * The kept reads whose publication was edited, read again, by the key of the read they replace.
 * Null when a publication could not be read as the scan just read it.
 */
async function editedConceptReads(
  { scan, kept, signal }: PatchInput,
  reads: ReadonlyMap<string, KeptConceptRead>,
  replacements: readonly ReplacedScanSource[],
): Promise<Map<string, KeptConceptRead> | null> {
  const replaced = new Map(replacements.map((item) => [item.source.path, item]));
  const stamps = new Map(kept.changes.files.map(({ path, stats }) => [path, fileStamp(stats)]));
  const { language } = scan.policy.publication;
  const fallbackTitle = repositoryPublicationMessages(language).sourceTitleFallback;
  const edited = new Map<string, Pick<KeptConceptRead, "file" | "stamp" | "concept">>();
  for (const [key] of kept.entries) {
    const read = reads.get(key);
    const replacement = read === undefined ? undefined : replaced.get(read.concept.path);
    if (read === undefined || replacement === undefined) continue;
    if (read.file !== read.concept.path) {
      edited.set(key, read);
      continue;
    }
    // No concept file registers this document, so its concept is made from its bytes.
    const derived = derivedDocumentConcept({
      path: read.concept.path,
      conceptId: read.concept.conceptId,
      fileUnitVersionId: replacement.units.find((unit) => unit.unitKind === "file")?.unitVersionId,
      language,
      fallbackTitle,
    });
    edited.set(key, { file: derived.file, stamp: derived.stamp, concept: derived.value });
  }
  const { publications } = await readKnowledgeQueryPublications(
    scan.repositoryRoot,
    [...edited.values()].map(({ file, concept }) => ({ file, value: concept })),
    scan.policy.limits.maxFileBytes,
    signal,
  );
  const texts = new Map(publications.map((publication) => [publication.file, publication]));
  const result = new Map<string, KeptConceptRead>();
  for (const [key, { file, stamp, concept }] of edited) {
    const text = texts.get(file);
    const publicationStamp = stamps.get(concept.path);
    if (publicationStamp === undefined) return null;
    if (text?.contentHash !== replaced.get(concept.path)!.source.contentHash) return null;
    const { content, contentHash, byteCount } = text;
    result.set(key, {
      file,
      stamp,
      concept,
      publication: { stamp: publicationStamp, text: { content, contentHash, byteCount } },
    });
  }
  return result;
}

/**
 * How fresh each concept is now, where `stored` is what it was before the edit. A concept that was
 * current held all it cites, so only one that was not, and cites a version that joined, needs the
 * whole index asked again.
 */
async function editedFreshness(input: {
  root: string;
  entries: readonly { concept: StoredConcept; stored: KnowledgeFreshness }[];
  /** What impact analysis judged now; it judges the same concepts it judged before the edit. */
  judged: ReadonlyMap<string, KnowledgeFreshness>;
  moved: ReturnType<typeof movedVersions>;
  next: KeptScanIndex;
}): Promise<(concept: StoredConcept, stored: KnowledgeFreshness) => KnowledgeFreshness> {
  const { entries, judged, moved, next } = input;
  const cites = (concept: StoredConcept, versions: ReadonlySet<string>) =>
    concept.sourceUnitVersionIds.some((id) => versions.has(id));
  const restored = next.heldVersions(
    new Set(
      entries
        .filter(({ concept, stored }) => stored !== "current" && cites(concept, moved.joined))
        .flatMap(({ concept }) => concept.sourceUnitVersionIds),
    ),
  );
  // Only a generated index cites no unit; it is as current as the publication it was compiled from.
  const compared = entries.some(({ concept }) => comparedWithPublication(concept));
  const bundles = compared
    ? await loadStoredBundleSnapshots(input.root)
    : new Map<string, string>();
  const currentPublication = compared ? next.publicationSnapshotId() : "";
  const cited = (concept: StoredConcept, currentUnits: ReadonlySet<string>) =>
    citedFreshness(concept, {
      currentUnits,
      observedOnly: false,
      compiledFrom: bundles.get(concept.path),
      currentPublication,
    });
  return (concept, stored) => {
    const judgment = judged.get(concept.conceptId);
    if (judgment !== undefined) return judgment;
    if (comparedWithPublication(concept)) return cited(concept, restored);
    if (stored !== "current")
      return cites(concept, moved.joined) ? cited(concept, restored) : stored;
    if (!cites(concept, moved.left)) return stored;
    return cited(
      concept,
      new Set(concept.sourceUnitVersionIds.filter((id) => !moved.left.has(id))),
    );
  };
}

function comparedWithPublication(concept: StoredConcept): boolean {
  return concept.sourceUnitVersionIds.length === 0 && concept.ownership === "lervo_generated";
}

/** What judging an edited text needs. Its linked claims did not move, so the kept judgment holds. */
async function judgedTextContext(
  scan: RepositoryKnowledgeScanInput,
): Promise<Parameters<typeof judgedText>[1]> {
  const { language } = scan.policy.publication;
  return {
    archiveScopes: archiveScopes(await loadDecisionTaxonomy(scan.repositoryRoot)),
    titles: { language, fallback: repositoryPublicationMessages(language).sourceTitleFallback },
  };
}
