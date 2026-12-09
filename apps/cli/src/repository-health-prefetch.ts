import { readRepositoryFile, repositoryFileExists } from "@lervo/context";
import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import {
  readRecordedDocumentLifecycleSummary,
  readRecordedDocumentStalenessReport,
} from "@lervo/repository-knowledge";
import {
  inspectKnowledgeResidentHealth,
  knowledgeStoreViewInspection,
  readConvergenceContinuityState,
  readConvergenceOwnerFence,
} from "@lervo/repository-knowledge-runtime";
import { inspectOperatingAttention } from "./operating-attention-inspection.js";
import { readHealthEventHistoryIncrementally } from "./repository-health-events.js";
import { readHealthAppearance } from "./repository-health-appearance.js";
import { healthLayoutPlan } from "./repository-health-layout.js";
import { projectLearnedNotice } from "./learned-notice-projection.js";
import { refreshLinkWeb } from "./link-web-projection.js";
import { readTurnGovernance, turnGovernanceSummary } from "./turn-governance.js";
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
import { observeRepositoryHead } from "./workstream-repository-head.js";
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

/**
 * Called only by detached prefetch or after a resident cycle. No provider, lint or mutation
 * authority. Returns the repository revision it captured, so a caller reuses that one walk.
 */
export async function prefetchRepositoryHealth(root: string): Promise<string> {
  const generation = await beginRepositoryHealthProjection(root);
  const now = new Date();
  const snapshot = await captureTerminalRepositorySnapshot(root);
  if (!(await repositoryFileExists(root, ".lervo/data/events.sqlite"))) {
    await publishRepositoryHealth(
      root,
      unknownRepositoryHealth(snapshot.revision, now, "event_store_missing"),
      generation,
    );
    return snapshot.revision;
  }
  const storage = await openReadOnlyProjectStorage(root);
  try {
    // Under store authority the freshness cycle runs in the knowledge store view, so its report,
    // cycle, and lifecycle are read there and judged against the view's HEAD, the revision the
    // cycle evaluated; the checkout's own copies stop at the move to store and never age out.
    const freshnessRoot = await knowledgeStoreViewInspection(root).then(
      (inspection) => inspection.stateRoot,
      () => root,
    );
    const [
      head,
      resident,
      maintenance,
      continuity,
      ownerRole,
      staleness,
      freshnessCycle,
      capture,
      attention,
      layout,
      appearance,
      findReplay,
      governance,
      linkWeb,
      nodeHealth,
      lifecycle,
    ] = await Promise.all([
      observeRepositoryHead(freshnessRoot, now),
      inspectKnowledgeResidentHealth(root, now).catch(() => null),
      state<NonNullable<HealthProjectionSources["maintenance"]>>(
        root,
        ".lervo/state/knowledge/maintenance-observation.json",
      ),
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
      readRecordedDocumentStalenessReport(freshnessRoot).catch(() => null),
      state<NonNullable<HealthProjectionSources["freshnessCycle"]>>(
        freshnessRoot,
        ".lervo/state/knowledge/freshness-cycle.json",
      ),
      state<{ lastCycleAt: string | null }>(
        root,
        ".lervo/state/knowledge/instruction-capture/state.json",
      ),
      inspectOperatingAttention({ repositoryRoot: root, observedAt: now, cachedSourcesOnly: true }),
      healthLayoutPlan({ root, revision: snapshot.revision, now }),
      readHealthAppearance(root),
      readFindReplaySummary(root),
      readTurnGovernance(root).then((state) => turnGovernanceSummary(state, now)),
      // ADR-0551: rebuilt here only when tracked Markdown changed; a failure leaves it unknown.
      refreshLinkWeb(root, now).catch(() => null),
      // ADR-0561: Node supervision and workstream replication debt join the Lervo debt line.
      state<NonNullable<HealthProjectionSources["nodeHealth"]>>(
        root,
        ".lervo/state/node-runtime-health.json",
      ),
      // ADR-0562: health reads the recorded shadow lifecycle and never evaluates it.
      readRecordedDocumentLifecycleSummary(freshnessRoot).catch(() => null),
    ]);
    let history: HealthProjectionSources["history"] = null;
    try {
      history = readHealthEventHistoryIncrementally(root, storage.events, now);
    } catch {
      /* Unreadable evidence stays unknown. */
    }
    const projection = projectRepositoryHealth({
      now,
      repositoryRevision: snapshot.revision,
      headRevision: head?.commit ?? null,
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
      appearance,
      findReplay,
      governance,
      linkWeb,
      nodeHealth,
    });
    // ADR-0601: the label is the revision captured before any read, so a racing repository edit
    // leaves a projection whose label readers already see as an earlier revision, never current.
    await publishRepositoryHealth(root, projection, generation);
    // ADR-0549: the learned notice is prepared here, off the prompt path. Failure loses one notice.
    await refreshLearnedNotice(root, now).catch(() => undefined);
    // ADR-0550: a weekly provider-free replay keeps the Find evaluation current.
    await refreshFindReplay(root, now).catch(() => undefined);
  } finally {
    await storage.close();
  }
  return snapshot.revision;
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
