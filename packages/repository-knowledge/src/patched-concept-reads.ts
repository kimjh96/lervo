import { UNVOUCHED_STAMP } from "./file-stamp.js";
import { bySourcePath, type KeptScanIndex, type ReplacedScanSource } from "./kept-scan-index.js";
import { derivedDocumentConcept } from "./current-document-concepts.js";
import { documentConceptId, isConceptDocument } from "./document-concepts.js";
import type { KeptConceptRead } from "./prepared-concept-reads.js";
import type { ChangedKeptCorpus } from "./prepared-corpus.js";
import type { PreparedEntryJudgment } from "./prepared-entry.js";
import { repositoryPublicationMessages } from "./publication-language.js";
import { readKnowledgeQueryPublications } from "./query-publications.js";
import {
  heldObservation,
  QueryReadRecorder,
  type KnowledgeReadObservation,
} from "./query-read-observation.js";
import { safePublicationPath } from "./repository-publication-files.js";
import type { RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import type { RepositorySource } from "./types.js";

/** A concept a query searches after the changes, with what the kept corpus judged of it. */
export interface PatchedConcept {
  /** The key its read is kept under; undefined when it was read now. */
  key: string | undefined;
  read: KeptConceptRead;
  /** Null when the kept corpus had no publication of it. */
  judgment: PreparedEntryJudgment | null;
}

export interface PatchedConceptReads {
  /** Every concept in the order a full preparation gives them. */
  concepts: PatchedConcept[];
  /** The publications the walk does not reach, as they were observed before they were read. */
  publications: KnowledgeReadObservation;
}

interface ConceptPatchInput {
  scan: RepositoryKnowledgeScanInput;
  kept: ChangedKeptCorpus;
  /** The kept corpus's concept reads, by key. */
  reads: ReadonlyMap<string, KeptConceptRead>;
  /** The index of the scan the corpus was prepared from. */
  index: KeptScanIndex;
  placed: readonly ReplacedScanSource[];
  gone: readonly string[];
  signal?: AbortSignal;
}

/**
 * The concepts a full preparation would search after files changed, came, or went, with the
 * publications of the changed ones read again. A registered concept whose document is gone keeps its
 * place without a publication, as a full preparation finds it unread.
 *
 * Null when a kept read was lost, when a changed document takes or leaves an identity that a
 * registration at another path has, or when a publication does not read as the scan just read it.
 */
export async function patchedConceptReads(
  input: ConceptPatchInput,
): Promise<PatchedConceptReads | null> {
  const replaced = new Map(input.placed.map((item) => [item.source.path, item]));
  const changed = changedConcepts(input, replaced);
  if (changed === null) return null;
  const { registered, derived } = changed;
  const { kept, scan, signal } = input;
  const { files, directories } = kept.changes.fingerprint;
  const beyondWalk = new QueryReadRecorder(scan.repositoryRoot, Date.now);
  // Which publications lie beyond the walk moves only with the paths it finds.
  const observed = kept.changes.paths !== null || !kept.publicationsHold;
  if (observed)
    await beyondWalk.publications(
      registered.map(({ read }) => read.concept.path),
      { directories: new Set(directories.keys()), files: new Set(files.keys()) },
      signal,
    );
  const gone = new Set(input.gone);
  const concepts = [...registered, ...derived];
  const reread = concepts.filter(({ key, read: { concept } }) => {
    if (key === undefined || replaced.has(concept.path) || gone.has(concept.path)) return true;
    return observed && !files.has(concept.path);
  });
  const { publications, unread } = await readKnowledgeQueryPublications(
    scan.repositoryRoot,
    reread.map(({ read: { file, concept } }) => ({ file, value: concept })),
    scan.policy.limits.maxFileBytes,
    signal,
  );
  // A full preparation reports a current document it could not read, and keeps no such corpus.
  if (unread.some((path) => replaced.get(path)?.source.status === "included")) return null;
  const texts = new Map(publications.map((publication) => [publication.file, publication]));
  const now = new Map<PatchedConcept, PatchedConcept>();
  for (const concept of reread) {
    const { file, stamp, concept: value } = concept.read;
    const text = texts.get(file);
    if (text === undefined) {
      now.set(concept, {
        ...concept,
        key: undefined,
        read: { ...concept.read, publication: null },
      });
      continue;
    }
    const { content, contentHash, byteCount } = text;
    const source = replaced.get(value.path)?.source;
    if (source?.status === "included" && source.contentHash !== contentHash) return null;
    const publicationStamp =
      files.get(value.path)?.stamp ??
      vouchedBeyondWalk(scan.repositoryRoot, value.path, beyondWalk);
    const publication = {
      stamp: publicationStamp ?? UNVOUCHED_STAMP,
      text: { content, contentHash, byteCount },
    };
    now.set(concept, {
      ...concept,
      key: undefined,
      read: { file, stamp, concept: value, publication },
    });
  }
  return {
    concepts: concepts.map((concept) => now.get(concept) ?? concept),
    publications: observed ? beyondWalk.finish() : heldObservation(kept.reads.publications),
  };
}

function vouchedBeyondWalk(
  root: string,
  path: string,
  recorder: QueryReadRecorder,
): string | undefined {
  const target = safePublicationPath(root, path);
  return target === null ? undefined : recorder.vouchedStamp(target);
}

/** Whether a scan's source is a current document, which has a concept. */
function currentDocument(source: RepositorySource | null | undefined): source is RepositorySource {
  return source?.status === "included" && isConceptDocument(source);
}

/**
 * The registered concepts, and those of documents without a registration, after the changes; the
 * new and edited ones still without their publications. Null as `patchedConceptReads` says.
 */
function changedConcepts(
  { scan, kept, reads, index, gone }: ConceptPatchInput,
  replaced: ReadonlyMap<string, ReplacedScanSource>,
): { registered: PatchedConcept[]; derived: PatchedConcept[] } | null {
  const registered: PatchedConcept[] = [];
  const derived = new Map<string, PatchedConcept>();
  for (const [key, judgment] of kept.entries) {
    const read = reads.get(key);
    if (read === undefined || (judgment !== null && read.publication === null)) return null;
    // A concept file registers a document at another path than its own.
    if (read.file !== read.concept.path) registered.push({ key, read, judgment });
    else derived.set(read.concept.path, { key, read, judgment });
  }
  const documents = new Map<string, ReplacedScanSource>();
  for (const [path, item] of replaced) if (currentDocument(item.source)) documents.set(path, item);
  const left = [...gone, ...replaced.keys()].filter((path) => !documents.has(path));
  const idOf = ({ sourceId }: RepositorySource) => documentConceptId(scan.projectId, sourceId);

  const yielded = new Set(kept.scanned.yieldedConceptIds);
  if (yielded.size > 0)
    for (const path of left) {
      const earlier = index.source(path);
      if (earlier !== null && yielded.has(idOf(earlier))) return null;
    }
  const pathOfId = new Map([...documents].map(([path, { source }]) => [idOf(source), path]));
  const registeredPaths = new Set<string>();
  for (const { read } of registered) {
    const current = pathOfId.get(read.concept.conceptId);
    if (current !== undefined && current !== read.concept.path) return null;
    registeredPaths.add(read.concept.path);
  }

  for (const path of left) derived.delete(path);
  const { language } = scan.policy.publication;
  const fallbackTitle = repositoryPublicationMessages(language).sourceTitleFallback;
  let came = false;
  for (const [path, { source, units }] of documents) {
    if (registeredPaths.has(path)) continue;
    const { file, stamp, value } = derivedDocumentConcept({
      path,
      conceptId: idOf(source),
      fileUnitVersionId: units.find((unit) => unit.unitKind === "file")?.unitVersionId,
      language,
      fallbackTitle,
    });
    const earlier = derived.get(path);
    came ||= earlier === undefined;
    derived.set(path, {
      key: undefined,
      read: { file, stamp, concept: value, publication: null },
      judgment: earlier?.judgment ?? null,
    });
  }
  const inOrder = [...derived.values()];
  if (came) inOrder.sort((one, other) => bySourcePath(one.read.concept, other.read.concept));
  return { registered, derived: inOrder };
}
