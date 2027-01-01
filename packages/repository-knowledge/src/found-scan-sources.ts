import { fileStamp } from "./file-stamp.js";
import { GIT_REVISION_SOURCE_PATH } from "./git-revision-source.js";
import type { ReplacedScanSource, ScanSourceChanges } from "./kept-scan-index.js";
import type { FollowedScanChanges, FoundScanPath, ScanPathKind } from "./scan-path-changes.js";
import {
  readRepositoryFile,
  repositoryFileSource,
  repositoryFileVerdict,
} from "./scanner-file-source.js";
import {
  entryNotFollowed,
  isPublicationPage,
  type RepositoryKnowledgeScanInput,
} from "./scanner-intake.js";
import { memoizedScanUnits, unitSource } from "./scanner-units.js";
import { skillManifestPath } from "./skill-contract-source-units.js";
import type { StoppedPatchReadings } from "./stopped-patch-readings.js";
import type { RepositorySource } from "./types.js";
import { walkedFileSource, walkedPathFields } from "./walked-file-source.js";

/** A path that an earlier scan had, and what it was to the walk. */
export interface HeldScanPath {
  path: string;
  kind: ScanPathKind;
}

interface FoundSourcesInput {
  scan: RepositoryKnowledgeScanInput;
  changes: FollowedScanChanges;
  /** The path of every source of the earlier scan that the walk found. */
  held: Iterable<HeldScanPath>;
  /** The generated files the earlier scan left out. */
  generatedPathsLeftOut: readonly string[];
  /**
   * What stopped patches finished; the caller keeps them when this one is stopped too. Absent for a
   * scan that no deadline stops.
   */
  readings?: StoppedPatchReadings;
}

/** The paths of these sources that a walk found; no path holds the revision. */
export function heldScanPaths(sources: readonly RepositorySource[]): HeldScanPath[] {
  return sources
    .filter(({ origin }) => origin !== "git_revision_adapter")
    .map(({ path, reason }) => ({ path, kind: pathKind(reason) }));
}

/**
 * The sources of the paths that came to a repository since a scan, as a scan reads them now, and the
 * paths of those that went (ADR-1169). Null when one of them decides more than its own source: a
 * file that a generation or a document move names, the manifest of a skill package, or one file more
 * than the policy's limit. Also null when a file changed since its stat.
 */
export async function foundSourceChanges(
  input: FoundSourcesInput,
): Promise<ScanSourceChanges | null> {
  const { scan, changes, held, generatedPathsLeftOut } = input;
  if (changes.paths === null) return { placed: [], gone: [] };
  const { found, stands } = changes.paths;
  if (!generatedPathsLeftOut.every((path) => stands(path, "file"))) return null;
  if (changes.fingerprint.files.size + generatedPathsLeftOut.length > scan.policy.limits.maxFiles)
    return null;
  const standing = new Map<string, ScanPathKind>();
  const gone: string[] = [];
  for (const { path, kind } of held) {
    if (stands(path, kind)) standing.set(path, kind);
    else gone.push(path);
  }
  const placed: ReplacedScanSource[] = [];
  const sourceOf = foundSourceReader(input);
  for (const path of found) {
    if (standing.get(path.path) === path.kind) continue;
    const source = await sourceOf(path);
    if (source === null) return null;
    if (source !== "none") placed.push(source);
  }
  return { placed, gone };
}

/** What a source without a stat was to the walk; any other one was a file. */
function pathKind(reason: RepositorySource["reason"]): ScanPathKind {
  if (reason === "policy_excluded") return "excluded";
  return reason === "symbolic_link" ? "symbolic_link" : "file";
}

/** Reads each found path as a scan does: its source, `none` for a page Lervo generated, or null. */
function foundSourceReader({
  scan,
  changes,
  readings,
}: FoundSourcesInput): (found: FoundScanPath) => Promise<ReplacedScanSource | "none" | null> {
  const { projectId, policy } = scan;
  const { identityPathByCurrentPath } = changes.lineages;
  const movedFrom = new Set(identityPathByCurrentPath.values());
  const extract = memoizedScanUnits.begin(scan);
  return async (found) => {
    scan.signal?.throwIfAborted();
    const { path } = found;
    // Two paths may name one identity then, which fails a scan, and moved bytes have bound units.
    if (identityPathByCurrentPath.has(path) || movedFrom.has(path)) return null;
    if (path === GIT_REVISION_SOURCE_PATH) return null;
    const named = { projectId, path, identityPath: undefined };
    if (found.kind !== "file")
      return { source: { ...walkedPathFields(named), ...entryNotFollowed(found.kind) }, units: [] };
    const { absolute, stat } = found;
    if (scan.generatedPaths?.has(path) === true) return null;
    // A file that came to a verified package moved its hash, so no scan was followed to here.
    if (skillManifestPath(path)) return null;
    if (await isPublicationPage(path, absolute, policy.publicationRoot)) return "none";
    const byteCount = Number(stat.stats.size);
    const walked = walkedFileSource({ ...named, byteCount, limits: policy.limits });
    if ("decided" in walked) return { source: walked.decided, units: [] };
    const stamp = fileStamp(stat.stats);
    const finished = readings?.finished(walked.unread, stamp) ?? null;
    if (finished !== null) return finished;
    const { reading, stats } = await readRepositoryFile(absolute, walked.unread);
    if (fileStamp(stats) !== stamp) return null;
    const source = repositoryFileSource(
      walked.unread,
      repositoryFileVerdict(reading),
      reading.content ?? undefined,
    );
    if (!unitSource(source) || source.content === undefined) return { source, units: [] };
    const units = extract({ ...source, content: source.content });
    // A racy stamp may hide a later edit of the same size, so it vouches for no reading.
    if (changes.fingerprint.files.get(path)?.racy === false)
      readings?.record({ ...source, contentHash: reading.contentHash }, stamp, units);
    return { source, units };
  };
}
