import { canonicalJson } from "@lervo/repository-knowledge";
import { repositoryHeadIdentity } from "@lervo/repository-knowledge-runtime";

import type { CheckoutBundleNews } from "./checkout-bundle-line.js";
import { leftByKilledWrites, refreshCheckoutBundle } from "./checkout-bundle-refresh.js";
import type { CapturedMoment } from "./inspected-moment.js";
import {
  keepKnowledgeLifecycleRecording,
  type TellUnkeptRecording,
} from "./knowledge-lifecycle-recording-failures.js";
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
 * Per checkout: when its generated knowledge was last looked at here, and the revision that look
 * settled; null when the look has to be made again whatever the revision (ADR-1139).
 */
const bundleLooks = new Map<string, { at: number; settled: string | null }>();
/** ADR-1139: the least time between two looks at one checkout's generated knowledge. */
const BUNDLE_LOOK_INTERVAL_MILLISECONDS = 60 * 60_000;
/** What a look tells the resident's log; a current bundle with nothing left tells nothing. */
export type TellBundleRefresh = (root: string, news: CheckoutBundleNews) => void;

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
 * the next prompt paid for a knowledge scan, past the hook budget in a large repository. The scan reuses the revision the health refresh captured (ADR-0601: one repository
 * walk), runs only for a checkout that has been prompted (its snapshot cache exists), runs one at
 * a time per process, and is not awaited by the refresh, the cycle, or `stop()`. A commit counts
 * as handled only once the cache holds its revision, so a scan whose result a concurrent edit
 * kept out of the cache is tried again at the next refresh. Working-tree edits alone leave HEAD
 * unchanged and rely on Stop's prefetch.
 *
 * ADR-1139: in the same slot it then rebuilds the checkout's generated knowledge when the revision
 * moved since the last look and that look is an hour old.
 *
 * ADR-0923: after it, in that slot, it records the knowledge lifecycle that operating attention and
 * health show, when the recorded one describes an earlier state and is an hour old. A health step
 * that failed after publishing throws only after both steps started.
 *
 * Both steps take the files and Git histories that did not change from kept readings (ADR-1107).
 * `keepReadings` is told which of the lifecycle's could not be stored; both record theirs for attention.
 * Why a lifecycle was not recorded is kept for attention too, and `tellUnkept` gets one that cannot be.
 */
export async function prefetchResidentProjections(
  root: string,
  movedAt: Date | null,
  keepReadings: KeepReadings,
  tellBundleRefresh: TellBundleRefresh,
  tellUnkept: TellUnkeptRecording,
): Promise<void> {
  // Read before the health walk, so a commit during it is never credited to the older revision.
  const commit = commitIdentity(root);
  const { repository, failure } = await prefetchRepositoryHealth(root, movedAt);
  await prefetchKnowledgeSnapshot(root, commit, repository.revision);
  await refreshGeneratedKnowledge(root, repository, keepReadings, tellBundleRefresh, tellUnkept);
  // A health step that failed after publishing is the refresh's failure, reported after the
  // snapshot step, never in place of it.
  if (failure !== null) throw failure;
}

async function prefetchKnowledgeSnapshot(
  root: string,
  commit: string | null,
  revision: string,
): Promise<void> {
  if (commit === null || prefetched.get(root) === commit || scanning) return;
  const cached = await cachedKnowledgeSnapshotRevision(root).catch(() => null);
  if (cached === null) return;
  if (cached === revision) {
    prefetched.set(root, commit);
    return;
  }
  scanning = true;
  void terminalKnowledgeSnapshotId(root, revision)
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
async function lifecycleRecordDue(
  root: string,
  repository: CapturedMoment,
  now: number,
  tellUnkept: TellUnkeptRecording,
): Promise<boolean> {
  const recorded = await readRecordedKnowledgeLifecycle({ root, repository });
  if (recorded?.current === true) {
    // Also when a command recorded it: why the resident could not is over.
    await keepKnowledgeLifecycleRecording(root, { status: "recorded" }, tellUnkept);
    return false;
  }
  const attempt = lifecycleAttempts.get(root);
  if (attempt !== undefined && !waited(attempt.at, attempt.wait, now)) return false;
  return (
    recorded === null ||
    waited(recorded.recordedAt.getTime(), LIFECYCLE_RECORD_INTERVAL_MILLISECONDS, now)
  );
}

/** Whether the checkout moved since its generated knowledge was settled and may be looked at now. */
function bundleLookDue(root: string, revision: string, now: number): boolean {
  const look = bundleLooks.get(root);
  if (look === undefined) return true;
  return look.settled !== revision && waited(look.at, BUNDLE_LOOK_INTERVAL_MILLISECONDS, now);
}

/** The bundle first, so that the lifecycle recorded after it describes the rebuilt one. */
async function refreshGeneratedKnowledge(
  root: string,
  repository: CapturedMoment,
  keepReadings: KeepReadings,
  tellBundleRefresh: TellBundleRefresh,
  tellUnkept: TellUnkeptRecording,
): Promise<void> {
  if (scanning) return;
  const now = Date.now();
  const { revision } = repository;
  const lifecycleDue = await lifecycleRecordDue(root, repository, now, tellUnkept);
  const bundleDue = bundleLookDue(root, revision, now);
  if (!(lifecycleDue || bundleDue) || scanning) return;
  scanning = true;
  void (async () => {
    if (bundleDue) await lookAtBundle(root, revision, now, tellBundleRefresh);
    if (lifecycleDue) await recordChangedLifecycle(root, revision, now, keepReadings, tellUnkept);
  })().finally(() => {
    scanning = false;
  });
}

async function lookAtBundle(
  root: string,
  revision: string,
  now: number,
  tell: TellBundleRefresh,
): Promise<void> {
  const refresh = await refreshCheckoutBundle(root);
  // After the rebuild, which deletes what killed writes left of Lervo's own.
  const left = await leftByKilledWrites(root);
  // A failure, and the end of the owner's hold, move no revision.
  const again =
    refresh.status === "failed" ||
    left.status === "left_unread" ||
    (refresh.status === "held" && refresh.code === "repository_owner_hold");
  bundleLooks.set(root, { at: now, settled: again ? null : revision });
  if (refresh.status !== "current") tell(root, refresh);
  if (left.status === "left_unread" || left.folders.length > 0) tell(root, left);
}

async function recordChangedLifecycle(
  root: string,
  revision: string,
  now: number,
  keepReadings: KeepReadings,
  tellUnkept: TellUnkeptRecording,
): Promise<void> {
  lifecycleAttempts.set(root, { at: now, wait: LIFECYCLE_RECORD_INTERVAL_MILLISECONDS });
  const recording = await recordRepositoryKnowledgeLifecycle(root, revision, keepReadings);
  if (recording.status === "repository_changed")
    lifecycleAttempts.set(root, { at: now, wait: LIFECYCLE_DISCARDED_RETRY_MILLISECONDS });
  // Attention shows the earlier record with its time, and why; the next interval tries again.
  await keepKnowledgeLifecycleRecording(root, recording, tellUnkept);
}
