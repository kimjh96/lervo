import { patchOrScan, replacedSources } from "./edited-scan-sources.js";
import {
  GIT_REVISION_SOURCE_PATH,
  observeGitHeadRevision,
  type GitRevisionObservation,
} from "./git-revision-source.js";
import {
  keptRepositoryScan,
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
  repositoryScanFingerprintChanges,
  type RepositoryScanChanges,
  type RepositoryScanFingerprint,
} from "./scan-fingerprint.js";
import { scanKeepingFileCaches } from "./scan-kept-files.js";
import type { RepositoryScanObservations } from "./scan-observations.js";
import { repositoryScanInputsDigest } from "./scan-reuse.js";
import { readRepositoryFile } from "./scanner-file-source.js";
import { gitRevisionSource, type RepositoryKnowledgeScanInput } from "./scanner-intake.js";
import type { RepositorySource } from "./types.js";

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
 * changed since are read, and only their snapshot groups are made again. It equals a full scan,
 * which is made instead, and kept, whenever more than included text or the revision changed.
 *
 * Evidence is no part of the repository, and its window moves with every recorded event, so a scan
 * that is given some is made in full and keeps nothing.
 */
export async function scanFollowingChanges(asked: FollowingInput): Promise<KeptFilesScan> {
  const { store, observations, needsText } = asked;
  const { supplementalSources = [], ...input } = asked.input;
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
  const changes = await repositoryScanFingerprintChanges(
    earlier.fingerprint,
    // A stored fingerprint names no racy file, so no bytes are ever judged.
    () => false,
    observations,
    input.signal,
  );
  if (changes === null) return null;
  const changed = await withChanges(input, earlier, changes);
  if (changed === null) return null;
  const { kept, replaced } = changed;
  const sources = await withTexts(input, kept, replaced, needsText);
  if (sources === null || !(await revisionStands(input, kept.fingerprint))) return null;
  // A cache this scan adds nothing to is written again only where a record says that it was not
  // stored.
  const unstoredFileCaches = await store.write([
    ["file-reads", null],
    ["source-units", null],
  ]);
  const unstoredScan = repositoryScanChanged(changes)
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

/** The kept scan after `changes`, and each source that was read for it, by its path. */
async function withChanges(
  scan: RepositoryKnowledgeScanInput,
  earlier: KeptRepositoryScan,
  changes: RepositoryScanChanges,
): Promise<{ kept: KeptRepositoryScan; replaced: Map<string, RepositorySource> } | null> {
  const { signal } = scan;
  const replacements = await replacedSources(
    { scan, changes, ...(signal === undefined ? {} : { signal }) },
    earlier.index,
  );
  if (replacements === null) return null;
  const index = earlier.index.replacing(replacements);
  if (index === null || index.textBytes > scan.policy.limits.maxTotalBytes) return null;
  return {
    kept: { ...earlier, index, fingerprint: changes.fingerprint },
    replaced: new Map(replacements.map(({ source }) => [source.path, source])),
  };
}

/**
 * The kept scan's sources as a scan with the file caches gives them: with the text of each file it
 * read, of each one the caller needs, and of the revision, and with any other text deferred. Null
 * when a file no longer holds the bytes its kept source names.
 */
async function withTexts(
  { projectId, signal }: RepositoryKnowledgeScanInput,
  kept: KeptRepositoryScan,
  replaced: ReadonlyMap<string, RepositorySource>,
  needsText: NeedsText,
): Promise<RepositorySource[] | null> {
  const sources = keptScanSources(kept);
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
