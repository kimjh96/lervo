import { readRepositoryFile, repositoryFileExists } from "@lervo/context";
import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import {
  readRecordedDocumentLifecycleSummary,
  readRecordedDocumentStalenessReport,
  refreshRepositoryLinkWeb,
  unlinkedStanding,
} from "@lervo/repository-knowledge";
import {
  inspectKnowledgeResidentHealth,
  readConvergenceContinuityState,
  readConvergenceOwnerFence,
  refreshNewInstructions,
  reobserveConvergence,
} from "@lervo/repository-knowledge-runtime";
import type { CapturedMoment } from "./inspected-moment.js";
import { inspectOperatingAttention } from "./operating-attention-inspection.js";
import { readHealthEventHistoryIncrementally } from "./repository-health-events.js";
import { recordUnshownStops, unshownEndedStops } from "./knowledge-stop-unshown-attention.js";
import { observeHealthFreshnessSource } from "./repository-health-freshness-source.js";
import { healthLayoutPlan } from "./repository-health-layout.js";
import { projectLearnedNotice } from "./learned-notice-projection.js";
import { outdatedWorktreeHooks } from "./linked-worktree-hook-line.js";
import { readTurnGovernance } from "./turn-governance-record.js";
import { turnGovernanceSummary } from "./turn-governance-tally.js";
import {
  readFindReplaySummary,
  runFindReplay,
  summarizeReplay,
  writeFindReplayReport,
} from "./find-replay.js";
import {
  readLearnedNotice,
  readLearnedNoticeCursor,
  writeLearnedNotice,
} from "./learned-notice-state.js";
import {
  projectRepositoryHealth,
  type HealthProjectionSources,
} from "./repository-health-projection.js";
import {
  beginRepositoryHealthProjection,
  publishRepositoryHealth,
} from "./repository-health-publication.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import { unknownRepositoryHealth } from "./repository-health-reader.js";

async function state<T>(root: string, path: string): Promise<T | null> {
  try {
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await readRepositoryFile(root, path, 1024 * 1024),
      ),
    );
    return value?.schemaVersion === 1 ? (value as T) : null;
  } catch {
    return null;
  }
}

/** What one prefetch captured, and what failed after publication, if anything did. */
export interface RepositoryHealthPrefetch {
  /** The repository as the prefetch captured it, so a caller reuses that one walk. */
  readonly repository: CapturedMoment;
  /**
   * The record of unshown stops when it could not be written (ADR-0852 decision 7), and that of new
   * instructions when it could not be brought up to date (ADR-1219). The steps after them ran
   * anyway; the caller reports it once its own steps are under way. Null otherwise.
   */
  readonly failure: Error | null;
}

/**
 * Called only by a running resident, also while a cycle runs. The call proves that the process
 * turns, not that the cycle moves, so `movedAt` says when it last did; without it, convergence keeps
 * the age of the last full cycle's record. No provider, lint or mutation authority.
 */
export async function prefetchRepositoryHealth(
  root: string,
  movedAt: Date | null = null,
): Promise<RepositoryHealthPrefetch> {
  const generation = await beginRepositoryHealthProjection(root);
  const now = new Date();
  const snapshot = await captureTerminalRepositorySnapshot(root);
  if (!(await repositoryFileExists(root, ".lervo/data/events.sqlite"))) {
    await publishRepositoryHealth(
      root,
      unknownRepositoryHealth(snapshot.revision, now, "event_store_missing"),
      generation,
    );
    return { repository: snapshot, failure: null };
  }
  const storage = await openReadOnlyProjectStorage(root);
  let failure: Error | null = null;
  try {
    const freshnessSource = await observeHealthFreshnessSource(root, now);
    const [
      resident,
      maintenance,
      continuity,
      ownerRole,
      staleness,
      freshnessCycle,
      capture,
      attention,
      layout,
      findReplay,
      governance,
      linkWeb,
      nodeHealth,
      lifecycle,
    ] = await Promise.all([
      inspectKnowledgeResidentHealth(root, now).catch(() => null),
      // The last cycle's record alone expires while the resident waits for other repositories.
      reobserveConvergence(storage, movedAt, now).catch(() => null),
      readConvergenceContinuityState(root).catch(() => null),
      readConvergenceOwnerFence(root)
        .then((fence) =>
          fence === null
            ? null
            : {
                role: fence.verdict.role,
                holderLabel: fence.verdict.holder?.label ?? null,
                holderHostHash: fence.verdict.holder?.hostHash ?? null,
              },
        )
        .catch(() => null),
      readRecordedDocumentStalenessReport(freshnessSource.root).catch(() => null),
      state<NonNullable<HealthProjectionSources["freshnessCycle"]>>(
        freshnessSource.root,
        ".lervo/state/knowledge/freshness-cycle.json",
      ),
      state<{ lastCycleAt: string | null }>(
        root,
        ".lervo/state/knowledge/instruction-capture/state.json",
      ),
      inspectOperatingAttention({ repositoryRoot: root, observedAt: now, cachedSourcesOnly: true }),
      healthLayoutPlan({ root, revision: snapshot.revision, now }),
      readFindReplaySummary(root),
      readTurnGovernance(root).then(
        (state) => turnGovernanceSummary(state, now),
        // A record that cannot be opened leaves the counts unknown, not the whole of health.
        () => null,
      ),
      // ADR-0551: brought here to what changed since the last look; a failure leaves it unknown.
      refreshRepositoryLinkWeb(root, now),
      // ADR-0561: Node supervision and workstream replication debt join the Lervo debt line.
      state<NonNullable<HealthProjectionSources["nodeHealth"]>>(
        root,
        ".lervo/state/node-runtime-health.json",
      ),
      // ADR-0562: health reads the recorded shadow lifecycle and never evaluates it.
      readRecordedDocumentLifecycleSummary(freshnessSource.root).catch(() => null),
    ]);
    // ADR-1108: read by the web just refreshed; a look that fails leaves who is asked unknown.
    const unlinked = await unlinkedStanding(root).catch(() => ({
      unknown: "unlinked_look_failed",
    }));
    let history: HealthProjectionSources["history"] = null;
    try {
      history = readHealthEventHistoryIncrementally(root, storage.events, now);
    } catch {
      /* Unreadable evidence stays unknown. */
    }
    const projection = projectRepositoryHealth({
      now,
      repositoryRevision: snapshot.revision,
      freshnessSource,
      headRevision: freshnessSource.head,
      resident,
      maintenance,
      continuity,
      ownerRole,
      staleness,
      lifecycle,
      freshnessCycle,
      captureObservedAt: capture?.lastCycleAt ?? null,
      attention,
      layout,
      history,
      findReplay,
      governance,
      linkWeb,
      unlinked,
      nodeHealth,
    });
    // ADR-0601: the label is the revision captured before any read, so a racing repository edit
    // leaves a projection whose label readers already see as an earlier revision, never current.
    await publishRepositoryHealth(
      root,
      { ...projection, ...outdatedWorktreeHooks(attention) },
      generation,
    );
    // ADR-0852 decision 7: an ended stop no turn was told of waits to be shown once. Recorded after
    // health is published, and its failure is returned rather than thrown, so a record it cannot
    // write neither hides health nor stops the steps after it; the caller reports it.
    if (history !== null)
      failure = await recordUnshownStops(root, unshownEndedStops(history, now), now).then(
        () => null,
        (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
      );
    // ADR-0549: the learned notice is prepared here, off the prompt path. Failure loses one notice.
    await refreshLearnedNotice(root, now).catch(() => undefined);
    // ADR-1219: what the base branch says now that running agents have not read. Failure leaves the
    // record of the last look.
    await refreshNewInstructions(root, now).catch((error: unknown) => {
      failure = bothFailures(failure, error);
    });
    // ADR-0550: a weekly provider-free replay keeps the Find evaluation current.
    await refreshFindReplay(root, now).catch(() => undefined);
  } finally {
    await storage.close();
  }
  return { repository: snapshot, failure };
}

/** One error for what failed after publishing, so that neither hides the other. */
function bothFailures(earlier: Error | null, error: unknown): Error {
  const later = error instanceof Error ? error : new Error(String(error));
  return earlier === null
    ? later
    : new AggregateError([earlier, later], `${earlier.message} ${later.message}`);
}

async function refreshLearnedNotice(root: string, now: Date): Promise<void> {
  const [cursor, previous] = await Promise.all([
    readLearnedNoticeCursor(root),
    readLearnedNotice(root),
  ]);
  const notice = await projectLearnedNotice({
    root,
    shownThrough: cursor?.shownThrough ?? null,
    // A cursor from before the journal covers every notice up to the time it was shown.
    noticesShownThrough: cursor?.noticesShownThrough ?? cursor?.shownAt ?? null,
    ...(cursor?.storeShownThrough === undefined
      ? {}
      : { storeShownThrough: cursor.storeShownThrough }),
    ...(previous?.storeUnread === undefined ? {} : { previousStoreUnread: previous.storeUnread }),
    now,
  });
  if (notice !== null) await writeLearnedNotice(root, notice);
}

const FIND_REPLAY_INTERVAL_MS = 7 * 86_400_000;

async function refreshFindReplay(root: string, now: Date): Promise<void> {
  const last = await readFindReplaySummary(root);
  if (last !== null && now.getTime() - Date.parse(last.observedAt) < FIND_REPLAY_INTERVAL_MS)
    return;
  // A failed replay records an empty report, so it retries next week instead of on every prefetch.
  const report = await runFindReplay({ root, maximumCases: 40, limit: 8, now }).catch(() =>
    summarizeReplay([], 8, now),
  );
  await writeFindReplayReport(root, report);
}
