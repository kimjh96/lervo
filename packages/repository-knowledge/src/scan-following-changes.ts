import { patchOrScan, replacedSources } from "./edited-scan-sources.js";
import { foundSourceChanges, heldScanPaths } from "./found-scan-sources.js";
import {
  GIT_REVISION_SOURCE_PATH,
  observeGitHeadRevision,
  type GitRevisionObservation,
} from "./git-revision-source.js";
import {
  keptRepositoryScan,
  keptScanChanged,
  keptScanSources,
  keptText,
  repositoryScanOfKept,
  storeRepositoryScan,
  storedRepositoryScan,
  type KeptRepositoryScan,
} from "./kept-repository-scan.js";
import type { PreparationCacheStore } from "./preparation-cache-shards.js";
import { queryPreparationBuild } from "./preparation-build.js";
import type { PreparedCorpusKey } from "./prepared-corpus.js";
import {
  repositoryScanChanged,
  repositoryScanFingerprintRacy,
  type RepositoryScanFingerprint,
} from "./scan-fingerprint.js";
import { repositoryScanSignal } from "./scan-abandonment.js";
import { repositoryScanPathChanges, type FollowedScanChanges } from "./scan-path-changes.js";
import { scanKeepingFileCaches } from "./scan-kept-files.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { repositoryScanInputsDigest } from "./scan-reuse.js";
import { readRepositoryFile } from "./scanner-file-source.js";
import { gitRevisionSource, type RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import type { RepositorySource } from "./types.js";

/**
 * Of the files a kept scan has, the share that may be read again to follow it. A followed scan makes
 * the units of each such file, which a full scan takes from its cache, so past about this share a
 * full scan is the cheaper one (ADR-1174).
 */
const FOLLOWED_FILES_SHARE = 1 / 10;

type KeptFilesScan = Awaited<ReturnType<typeof scanKeepingFileCaches>>;
type NeedsText = (path: string, contentHash: string) => boolean;

interface FollowingInput {
  input: RepositoryKnowledgeScanInput;
  store: PreparationCacheStore;
  observations: RepositoryScanObservations;
  /** Whether the caller reads the text of these bytes; every other unchanged text is deferred. */
  needsText: NeedsText;
}

/**
 * The scan of a repository from the one an earlier command kept (ADR-1163): only the files that
 * changed, came, or went since are read, and only their snapshot groups are made again. It equals a
 * full scan, which is made instead, and kept, whenever anything else changed.
 *
 * Evidence is no part of the repository, and its window moves with every recorded event, so a scan
 * that is given some is made in full and keeps nothing.
 */
export async function scanFollowingChanges(asked: FollowingInput): Promise<KeptFilesScan> {
  const { store, observations, needsText } = asked;
  // ADR-0832: a followed scan listens to the run that abandons its scans, as a full one does.
  const signal = repositoryScanSignal(asked.input.signal);
  const { supplementalSources = [], ...own } = asked.input;
  const input = signal === undefined ? own : { ...own, signal };
  if (supplementalSources.length > 0)
    return scanKeepingFileCaches(asked.input, store, observations, needsText);
  const key = { build: await queryPreparationBuild(), inputs: repositoryScanInputsDigest(input) };
  const followed = await patchOrScan(input.signal, () => patchedScan({ ...asked, input }, key));
  if (followed !== null) return followed;
  const scanned = await scanKeepingFileCaches(input, store, observations, needsText);
  // The next full scan pays for a file cache that was not stored, so none is put off meanwhile.
  if (scanned.fingerprint === null || scanned.unstoredScanCaches.length > 0) return scanned;
  const kept = keptRepositoryScan(scanned.scan, scanned.fingerprint);
  if (kept === null) return scanned;
  return { ...scanned, unstoredScanCaches: await storeRepositoryScan(store, kept, key) };
}

/** The kept scan with what changed since put in its place; null when a full scan has to judge. */
async function patchedScan(
  { input, store, observations, needsText }: FollowingInput,
  key: PreparedCorpusKey,
): Promise<KeptFilesScan | null> {
  const earlier = await storedRepositoryScan(store, key, input.policy);
  if (earlier === null) return null;
  const changes = await repositoryScanPathChanges({
    fingerprint: earlier.fingerprint,
    generatedPathsLeftOut: earlier.fields.generatedPathsLeftOut,
    observations,
    maxFiles: input.policy.limits.maxFiles,
    signal: input.signal,
  });
  if (changes === null || !cheaperToFollow(changes, earlier)) return null;
  const changed = await withChanges(input, earlier, changes);
  if (changed === null) return null;
  const { kept } = changed;
  const sources = await withTexts(input, changed, needsText);
  if (sources === null || !(await revisionStands(input, kept.fingerprint))) return null;
  // A cache this scan adds nothing to is written again only where a record says that it was not
  // stored.
  const unstoredFileCaches = await store.write([
    ["file-reads", null],
    ["source-units", null],
  ]);
  const unstoredScan = standsForLater(changes, kept.fingerprint)
    ? await storeRepositoryScan(store, kept, key, earlier)
    : await store.write([
        ["kept-scan", null],
        ["kept-scan-witness", null],
      ]);
  return {
    scan: repositoryScanOfKept(kept, sources),
    fingerprint: kept.fingerprint,
    unstoredScanCaches: [...unstoredFileCaches, ...unstoredScan],
  };
}

/**
 * Whether the next scan does better to follow this one than the one it followed. While a stamp proves
 * nothing, that file would be read again from either; but from this one it is an edit, and only an
 * edit of ordinary text is followed, where the one before still finds an image that came (ADR-1174).
 */
function standsForLater(
  changes: FollowedScanChanges,
  fingerprint: RepositoryScanFingerprint,
): boolean {
  return (
    (repositoryScanChanged(changes) || changes.paths !== null) &&
    !repositoryScanFingerprintRacy(fingerprint)
  );
}

/** Whether a followed scan would read few enough files to cost less than a full one. */
function cheaperToFollow(
  { files, paths }: FollowedScanChanges,
  { fingerprint }: KeptRepositoryScan,
): boolean {
  const found = paths?.found.filter(({ kind }) => kind === "file") ?? [];
  return files.length + found.length <= fingerprint.files.size * FOLLOWED_FILES_SHARE;
}

/** The kept scan after what changed, its sources, and each one that was read for it, by path. */
interface ChangedScan {
  kept: KeptRepositoryScan;
  sources: RepositorySource[];
  replaced: ReadonlyMap<string, RepositorySource>;
}

async function withChanges(
  scan: RepositoryKnowledgeScanInput,
  earlier: KeptRepositoryScan,
  changes: FollowedScanChanges,
): Promise<ChangedScan | null> {
  const { signal, policy } = scan;
  const edited = await replacedSources(
    { scan, changes, ...(signal === undefined ? {} : { signal }) },
    earlier.index,
  );
  if (edited === null) return null;
  const sources = keptScanSources(earlier);
  const moved = await foundSourceChanges({
    ...{ scan, changes, held: heldScanPaths(sources) },
    generatedPathsLeftOut: earlier.fields.generatedPathsLeftOut,
  });
  if (moved === null) return null;
  const placed = [...edited, ...moved.placed];
  const index = earlier.index.changed({ placed, gone: moved.gone });
  if (index === null || index.textBytes > policy.limits.maxTotalBytes) return null;
  return {
    ...keptScanChanged(earlier, sources, { index, fingerprint: changes.fingerprint }, moved),
    replaced: new Map(placed.map(({ source }) => [source.path, source])),
  };
}

/**
 * The changed scan's sources as a scan with the file caches gives them: with the text of each file
 * it read, of each one the caller needs, and of the revision, and with any other text deferred.
 * Null when a file no longer holds the bytes its kept source names.
 */
async function withTexts(
  { projectId, signal }: RepositoryKnowledgeScanInput,
  { kept, sources: held, replaced }: ChangedScan,
  needsText: NeedsText,
): Promise<RepositorySource[] | null> {
  const sources = [...held];
  for (const [position, source] of sources.entries()) {
    if (!keptText(source)) continue;
    const read = replaced.get(source.path) ?? revisionSource(projectId, source, kept.fingerprint);
    if (read !== null) {
      sources[position] = read;
    } else if (needsText(source.path, source.contentHash)) {
      signal?.throwIfAborted();
      const { absolute } = kept.fingerprint.files.get(source.path)!;
      const { reading } = await readRepositoryFile(absolute, source);
      if (reading.content === null || reading.contentHash !== source.contentHash) return null;
      sources[position] = { ...source, content: reading.content };
    } else {
      sources[position] = { ...source, contentRetention: "deferred" };
    }
  }
  return sources;
}

/** The observed revision with its text, which no file holds; null for any other source. */
function revisionSource(
  projectId: string,
  { path }: RepositorySource,
  { revision }: RepositoryScanFingerprint,
): RepositorySource | null {
  if (path !== GIT_REVISION_SOURCE_PATH) return null;
  const observed = JSON.parse(revision) as GitRevisionObservation;
  return observed.status === "observed" ? gitRevisionSource(projectId, observed) : null;
}

/** Whether the revision is still the one the scan names, as a full scan asks at its end. */
async function revisionStands(
  { repositoryRoot }: RepositoryKnowledgeScanInput,
  { revision }: RepositoryScanFingerprint,
): Promise<boolean> {
  return JSON.stringify(await observeGitHeadRevision(repositoryRoot)) === revision;
}
