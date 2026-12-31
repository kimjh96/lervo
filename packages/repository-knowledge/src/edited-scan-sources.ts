import { sep } from "node:path";

import { fileStamp } from "./file-stamp.js";
import type { KeptScanIndex, ReplacedScanSource } from "./kept-scan-index.js";
import { assertMovedSourceBindings } from "./moved-source-bindings.js";
import type { RepositoryScanChanges } from "./scan-fingerprint.js";
import { gitRevisionSource, type RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import {
  readRepositoryFile,
  repositoryFileSource,
  repositoryFileVerdict,
} from "./scanner-file-source.js";
import { memoizedScanUnits, unitSource } from "./scanner-units.js";
import type { StoppedPatchReadings } from "./stopped-patch-readings.js";
import {
  beginsWithHeaderLine,
  holdsPublicationPage,
  structuralPublicationHeader,
} from "./structural-publication-ownership.js";
import type { RepositorySource } from "./types.js";
import { walkedFileSource } from "./walked-file-source.js";

export interface EditedSourcesInput {
  scan: RepositoryKnowledgeScanInput;
  changes: RepositoryScanChanges;
  /**
   * What stopped patches finished; the caller keeps them when this one is stopped too. Absent for a
   * patch that no deadline stops.
   */
  readings?: StoppedPatchReadings;
  signal?: AbortSignal;
}

/**
 * What a patch makes, or null when it failed to read or judge an input: the full scan that follows
 * reads the same inputs, meets the same failure, and reports it.
 */
export async function patchOrScan<T>(
  signal: AbortSignal | undefined,
  patch: () => Promise<T | null>,
): Promise<T | null> {
  try {
    return await patch();
  } catch (error) {
    if (signal?.aborted === true) throw signal.reason;
    if (codedFailure(error)) return null;
    throw error;
  }
}

/** A failure this package or the filesystem names; anything else is a defect of the patch. */
function codedFailure(error: unknown): boolean {
  return error instanceof Error && "code" in error;
}

/** Text a scan includes and extracts as it is, not a resource or a file it only lists. */
function ordinaryText(source: RepositorySource | null): source is RepositorySource {
  return source?.status === "included" && source.reason === undefined;
}

/** Whether a file belongs to a skill package that the scan verified as a whole. */
export function verifiedSkillPackages({
  fingerprint,
}: Pick<RepositoryScanChanges, "fingerprint">): (absolute: string) => boolean {
  const packages = [...fingerprint.skillPackages.keys()].map((path) => `${path}${sep}`);
  return (absolute) => packages.some((directory) => absolute.startsWith(directory));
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
  { scan, changes }: EditedSourcesInput,
  index: KeptScanIndex,
): EditedFile[] | null {
  const inSkillPackage = verifiedSkillPackages(changes);
  const edits: EditedFile[] = [];
  for (const { path, absolute, stats } of changes.files) {
    if (inSkillPackage(absolute)) return null;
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
export async function replacedSources(
  input: EditedSourcesInput,
  index: KeptScanIndex,
): Promise<ReplacedScanSource[] | null> {
  const { scan, changes, readings, signal } = input;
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
    const finished = readings?.finished(unread, stamp) ?? null;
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
      readings?.record({ ...source, contentHash: reading.contentHash }, stamp, replacement.units);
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
