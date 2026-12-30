import { canonicalJson, snapshotConfiguredKeepingFiles } from "@lervo/repository-knowledge";
import { repositoryHeadIdentity } from "@lervo/repository-knowledge-runtime";

import { prefetchRepositoryHealth } from "./repository-health-prefetch.js";
import { readRecordedKnowledgeLifecycle } from "./terminal-knowledge-lifecycle-cache.js";
import { recordRepositoryKnowledgeLifecycle } from "./terminal-knowledge-lifecycle-inspection.js";
import type { KeepReadings } from "./terminal-knowledge-lifecycle-readings.js";
import {
  cachedKnowledgeSnapshotRevision,
  terminalKnowledgeSnapshotId,
} from "./terminal-knowledge-snapshot.js";

/** Per checkout: the commit identity whose prompt snapshot is cached. */
const prefetched = new Map<string, string>();
/** One scan at a time per process: a scan holds the one shared thread for seconds. */
let scanning = false;
/** Per checkout: when its knowledge lifecycle was last inspected here, and the wait after it. */
const lifecycleAttempts = new Map<string, { at: number; wait: number }>();
/**
 * ADR-0923: the least time between two lifecycle inspections of one checkout. An inspection looks
 * at the whole repository, and a busy one changes many times an hour.
 */
const LIFECYCLE_RECORD_INTERVAL_MILLISECONDS = 60 * 60_000;
/**
 * ADR-0923: the wait after an inspection whose result was discarded because the files changed
 * while it ran. It bounds a repository that changes during every inspection to six an hour.
 */
const LIFECYCLE_DISCARDED_RETRY_MILLISECONDS = 10 * 60_000;

/**
 * What a commit, checkout or reset moves: HEAD, the ref it names, and packed refs. The index is
 * left out because `git status` and `git add` rewrite it without changing the bytes a scan reads.
 */
function commitIdentity(root: string): string | null {
  try {
    const { head, ref, packedRefs } = repositoryHeadIdentity(root) as Record<string, unknown>;
    return canonicalJson({ head, ref, packedRefs });
  } catch {
    return null;
  }
}

/**
 * The rebuildable projections a resident refreshes after a change: the repository health, then,
 * once a commit moved HEAD, the knowledge snapshot the next compact prompt reads. Stop prefetches
 * that snapshot for each turn's final bytes; a resident commit afterwards moved the revision, and
 * the next prompt paid a full knowledge scan (about 10 seconds on this repository), past the hook
 * budget. The scan reuses the revision the health refresh captured (ADR-0601: one repository
 * walk), runs only for a checkout that has been prompted (its snapshot cache exists), runs one at
 * a time per process, and is not awaited by the refresh, the cycle, or `stop()`. A commit counts
 * as handled only once the cache holds its revision, so a scan whose result a concurrent edit
 * kept out of the cache is tried again at the next refresh. Working-tree edits alone leave HEAD
 * unchanged and rely on Stop's prefetch.
 *
 * ADR-0923: in the same slot it then records the knowledge lifecycle that operating attention and
 * health show, when the recorded one describes an earlier state and is an hour old. A health step
 * that failed after publishing throws only after both steps started.
 *
 * Both steps take the files and Git histories that did not change from kept readings (ADR-1107);
 * `keepReadings` is told which of theirs could not be stored.
 */
export async function prefetchResidentProjections(
  root: string,
  movedAt: Date | null,
  keepReadings: KeepReadings,
): Promise<void> {
  // Read before the health walk, so a commit during it is never credited to the older revision.
  const commit = commitIdentity(root);
  const { revision, failure } = await prefetchRepositoryHealth(root, movedAt);
  await prefetchKnowledgeSnapshot(root, commit, revision, keepReadings);
  await recordChangedLifecycle(root, revision, keepReadings);
  // A health step that failed after publishing is the refresh's failure, reported after the
  // snapshot step, never in place of it.
  if (failure !== null) throw failure;
}

async function prefetchKnowledgeSnapshot(
  root: string,
  commit: string | null,
  revision: string,
  keepReadings: KeepReadings,
): Promise<void> {
  if (commit === null || prefetched.get(root) === commit || scanning) return;
  const cached = await cachedKnowledgeSnapshotRevision(root).catch(() => null);
  if (cached === null) return;
  if (cached === revision) {
    prefetched.set(root, commit);
    return;
  }
  scanning = true;
  const scan = async (scanned: string) => {
    const kept = await snapshotConfiguredKeepingFiles(scanned);
    keepReadings(kept.unstoredPreparationCaches);
    return kept;
  };
  void terminalKnowledgeSnapshotId(root, revision, scan)
    .then(async () => {
      if ((await cachedKnowledgeSnapshotRevision(root)) === revision) prefetched.set(root, commit);
    })
    // A failed scan costs only the next prompt's scan; the next refresh tries again.
    .catch(() => undefined)
    .finally(() => {
      scanning = false;
    });
}

/** Whether `wait` passed since `at`. A time in the future tells no age, so it never holds back. */
function waited(at: number, wait: number, now: number): boolean {
  return at > now || now - at >= wait;
}

/** Whether the recorded lifecycle describes an earlier state and may be inspected again now. */
async function lifecycleRecordDue(root: string, revision: string, now: number): Promise<boolean> {
  const recorded = await readRecordedKnowledgeLifecycle({ root, repositoryRevision: revision });
  if (recorded?.current === true) return false;
  const attempt = lifecycleAttempts.get(root);
  if (attempt !== undefined && !waited(attempt.at, attempt.wait, now)) return false;
  return (
    recorded === null ||
    waited(recorded.recordedAt.getTime(), LIFECYCLE_RECORD_INTERVAL_MILLISECONDS, now)
  );
}

async function recordChangedLifecycle(
  root: string,
  revision: string,
  keepReadings: KeepReadings,
): Promise<void> {
  if (scanning) return;
  const now = Date.now();
  if (!(await lifecycleRecordDue(root, revision, now)) || scanning) return;
  scanning = true;
  lifecycleAttempts.set(root, { at: now, wait: LIFECYCLE_RECORD_INTERVAL_MILLISECONDS });
  void recordRepositoryKnowledgeLifecycle(root, revision, keepReadings)
    .then((outcome) => {
      if (outcome === "repository_changed")
        lifecycleAttempts.set(root, { at: now, wait: LIFECYCLE_DISCARDED_RETRY_MILLISECONDS });
    })
    // Attention keeps showing the earlier record with its time; the next interval tries again.
    .catch(() => undefined)
    .finally(() => {
      scanning = false;
    });
}
