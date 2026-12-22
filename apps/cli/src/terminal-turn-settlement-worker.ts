// The detached worker that records turns which ended without a Stop hook (event schema 12). A hook
// wrote a settlement request; this records `terminal.turn.observed` with the turn's `ending` and
// `completionResult: not_checked`, its repository change, its skill assessment, and its governance check.
import { turnEndingEventSchemaVersion } from "@lervo/event-contract";
import type { RepositorySnapshot } from "@lervo/orchestrator";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  planRepositoryChangeInRepository,
  sha256,
} from "@lervo/repository-knowledge";
import {
  enqueueTerminalSkillTurn,
  readRepositoryKnowledgeJobAdmission,
} from "@lervo/repository-knowledge-runtime";
import type { EventEnvelope } from "@lervo/schemas";

import { detachedRunFailureCode } from "./detached-run-failures.js";
import { terminalEventDraft } from "./terminal-event-coordinates.js";
import { inspectTerminalLifecycle } from "./terminal-lifecycle-inspection.js";
import { readPreparedRepositorySnapshot } from "./terminal-prepared-snapshot.js";
import { appendTerminalRepositoryChange } from "./terminal-repository-change.js";
import { gitHeadRevision } from "./terminal-repository-revision.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { recordSettledTurnGovernance } from "./terminal-settled-turn-governance.js";
import { preparedTurnExpectationFromContext } from "./terminal-turn-observation.js";
import {
  listTerminalTurnSettlements,
  removeTerminalTurnSettlement,
  settledTerminalTurnEventId,
  type TerminalTurnSettlementRequest,
} from "./terminal-turn-settlement.js";
import {
  acquireTerminalTurnSettlementLease,
  countTerminalTurnSettlementDrops,
  recordTerminalTurnSettlementFailure,
} from "./terminal-turn-settlement-lease.js";
import { terminalTurnSettlementFailures } from "./terminal-turn-settlement-failures.js";
import { selectedTerminalDocuments } from "./terminal-turn-selection.js";
import { terminalTurnAlreadyObserved } from "./terminal-unobserved-turn-end.js";
import { verifiedCurrentWorkstream } from "./workstream-services.js";

/**
 * Records the turn `request` names, unless it was recorded already or its context is gone. Returns
 * whether it recorded one. The repository revisions and change come from the two prepared
 * snapshots, so they do not move with what the next turn does meanwhile. `lifecycleStatus` is the
 * only part that reads live state: the lifecycle observed when the turn was settled.
 */
async function settleTurn(
  root: string,
  storage: ProjectStorage,
  request: TerminalTurnSettlementRequest,
  now: Date,
): Promise<boolean> {
  const eventId = settledTerminalTurnEventId(request.contextEventId);
  const context = storage.events.get(request.contextEventId);
  if (context === null || context.type !== "terminal.context.prepared") return false;
  const recorded = storage.events.get(eventId);
  if (recorded !== null) {
    await retrySettledTurnGovernance(root, storage, request, context, recorded, now);
    return false;
  }
  if (terminalTurnAlreadyObserved(storage, context)) return false;
  const payload = context.payload as Record<string, unknown>;
  const executionRoot = request.executionRoot;
  const linked = executionRoot !== root;
  // The request keeps the session only as its digest, which the workspace check accepts.
  const expectation = {
    ...preparedTurnExpectationFromContext(context, request.provider, ""),
    providerSessionDigest: request.providerSessionDigest,
  };
  const before = await readPreparedRepositorySnapshot(executionRoot, expectation.observationId);
  const after = await settledTurnEndSnapshot(request);
  const lifecycle = await inspectTerminalLifecycle(root, expectation, undefined, executionRoot);
  const beforeRevision = before?.revision ?? expectation.repositoryRevision;
  const afterRevision = after?.revision ?? lifecycle.repositoryChange.afterRevision;
  const changed = beforeRevision !== afterRevision;
  const finalWorkstream = await verifiedCurrentWorkstream(storage, executionRoot);
  const occurredAt = now.toISOString();
  // A linked worktree's branch changes are not the repository's (ADR-0633).
  const change =
    !linked &&
    changed &&
    before !== null &&
    after !== null &&
    (storage.writableEventSchemaVersion ?? 1) >= 3
      ? await planRepositoryChangeInRepository({
          repositoryRoot: root,
          projectId: storage.manifest.projectId,
          sourceKind: "terminal_turn",
          sourceEventId: eventId,
          before,
          after,
          occurredAt,
        })
      : null;
  if (change !== null) {
    const stored = await storage.artifacts.put(change.manifestContent);
    if (stored.contentHash !== change.payload.sourceManifest.contentHash)
      throw new Error("The repository change manifest differs from its stored artifact.");
  }
  const admission = await readRepositoryKnowledgeJobAdmission(root);
  const coordinates = {
    runId: context.runId,
    sessionId: context.sessionId,
    providerSessionDigest: request.providerSessionDigest,
    providerTurnDigest:
      typeof payload.providerTurnDigest === "string" ? payload.providerTurnDigest : null,
  };
  const selected = selectedTerminalDocuments(storage.events, context);
  const binding = expectation.workspaceBinding;
  storage.events.transact((transaction) => {
    transaction.append({
      ...terminalEventDraft({
        eventId,
        projectId: storage.manifest.projectId,
        coordinates,
        provider: request.provider,
        type: "terminal.turn.observed",
        occurredAt,
        payload: {
          observationId: `tobs_${sha256(eventId).slice("sha256:".length, "sha256:".length + 32)}`,
          contextEventId: context.eventId,
          referenceEventIds: [],
          referenceCount: 0,
          selectedCount: selected.length,
          pathMentionCount: 0,
          // No Stop hook passed the turn's last message, so nothing it cited is observed.
          referenceTelemetry: "unavailable",
          lifecycleStatus: lifecycle.status,
          completionResult: "not_checked",
          ending: request.ending,
          repositoryRevisionBefore: beforeRevision,
          repositoryRevisionAfter: afterRevision,
          repositoryChanged: changed,
          finalWorkstreamId: finalWorkstream?.workstreamId ?? null,
          finalWorkstreamRevision: finalWorkstream?.revision ?? null,
          finalWorkstreamSnapshotHash:
            finalWorkstream === null ? null : sha256(`${canonicalJson(finalWorkstream)}\n`),
          providerSessionDigest: coordinates.providerSessionDigest,
          providerTurnDigest: coordinates.providerTurnDigest,
          workspaceExecutionKind: binding?.executionKind ?? null,
          workspaceId: binding?.workspaceId ?? null,
          workspaceGeneration: binding?.workspaceGeneration ?? null,
          workspaceRevision: binding?.workspaceRevision ?? null,
          assignmentId: binding?.assignmentId ?? null,
          leaseGeneration: binding?.leaseGeneration ?? null,
          writerSessionId: binding?.writerSessionId ?? null,
          workspaceCheckpointEventId: null,
        },
      }),
      schemaVersion: turnEndingEventSchemaVersion,
    });
    if (change !== null)
      appendTerminalRepositoryChange(transaction, {
        projectId: storage.manifest.projectId,
        coordinates,
        provider: request.provider,
        occurredAt,
        change,
        admission,
      });
  });
  // The practice-usage projection needs a skill assessment for every observed turn.
  await enqueueTerminalSkillTurn(root, {
    provider: request.provider,
    providerSessionDigest: request.providerSessionDigest,
    providerTurnDigest: coordinates.providerTurnDigest,
    contextEventId: context.eventId,
    turnEventId: eventId,
    repositoryRevision: await gitHeadRevision(executionRoot),
    start: request.transcriptStart,
    end: request.transcriptEnd,
    enqueuedAt: occurredAt,
  });
  // Last, so a check that fails and is retried never costs the turn its own record.
  if (changed && before !== null && after !== null)
    await recordSettledTurnGovernance({
      root,
      storage,
      request,
      context,
      before,
      after,
      endedAt: turnEndedAt(request, now),
    });
  return true;
}

/** A turn whose end the worker captures itself ended, for its check, at that capture. */
function turnEndedAt(request: TerminalTurnSettlementRequest, now: Date): Date {
  return request.afterObservationId === null ? now : new Date(request.requestedAt);
}

/**
 * The check of a turn an earlier attempt already recorded, when that attempt failed after the
 * record. A turn whose change was not observed has none to check. The end a retry reads must be
 * the one the record names; a checkout that moved on since is a failure, never another change.
 */
async function retrySettledTurnGovernance(
  root: string,
  storage: ProjectStorage,
  request: TerminalTurnSettlementRequest,
  context: EventEnvelope,
  recorded: EventEnvelope,
  now: Date,
): Promise<void> {
  const { repositoryChanged, repositoryRevisionAfter } = recorded.payload as Record<
    string,
    unknown
  >;
  const { observationId } = context.payload as Record<string, unknown>;
  if (repositoryChanged !== true || typeof observationId !== "string") return;
  const before = await readPreparedRepositorySnapshot(request.executionRoot, observationId);
  const after = await settledTurnEndSnapshot(request);
  if (before === null || after === null) return;
  if (after.revision !== repositoryRevisionAfter)
    throw new Error("The checkout no longer holds what the settled turn left.");
  await recordSettledTurnGovernance({
    root,
    storage,
    request,
    context,
    before,
    after,
    endedAt: turnEndedAt(request, now),
  });
}

/** The snapshot the next prompt took, or for a session start, the checkout as it is now. */
function settledTurnEndSnapshot(
  request: TerminalTurnSettlementRequest,
): Promise<RepositorySnapshot | null> {
  return request.afterObservationId === null
    ? captureTerminalRepositorySnapshot(request.executionRoot)
    : readPreparedRepositorySnapshot(request.executionRoot, request.afterObservationId);
}

/**
 * Settles every pending request of the repository `cwd` belongs to, under the single-flight lease:
 * a second worker finds it held and leaves. Below writer schema 12 nothing can be recorded, so the
 * requests are dropped and counted. A request that fails is retried by a later worker and dropped
 * and counted after its last attempt; one that recorded, or whose turn needs no record, is removed.
 *
 * Nobody reads this detached run's output, so each failure is kept for the attention report as
 * `turn_settlement_failed` until that part succeeds again (pli_47954897): the run's own failure is
 * thrown after it is kept, and when it cannot be kept either, both are thrown, the run's first.
 */
export async function settleTerminalTurns(cwd: string, now = () => new Date()): Promise<number> {
  const { evidenceRoot: root } = await resolveCommandRoots(cwd);
  let settled: number | null;
  try {
    settled = await settleAsTheWorker(root, now);
  } catch (error) {
    await terminalTurnSettlementFailures
      .keep(root, "worker", detachedRunFailureCode(error), now())
      .catch((keepError: unknown) => {
        throw new AggregateError(
          [error, keepError],
          "Lervo could not settle ended turns, and could not keep that failure",
        );
      });
    throw error;
  }
  // A run that found the lease held settled nothing, so it neither failed nor succeeded.
  if (settled !== null) await terminalTurnSettlementFailures.keep(root, "worker", null, now());
  return settled ?? 0;
}

/** The run under the lease; null when another worker holds it. */
async function settleAsTheWorker(root: string, now: () => Date): Promise<number | null> {
  const release = await acquireTerminalTurnSettlementLease(root, now());
  if (release === null) return null;
  let settled = 0;
  try {
    const requests = await listTerminalTurnSettlements(root, now());
    if (requests.length === 0) {
      // Nothing waits, so no kept failure still holds a turn back.
      await terminalTurnSettlementFailures.clear(root);
      return 0;
    }
    const storage = await openProjectStorage(root);
    try {
      if ((storage.writableEventSchemaVersion ?? 1) < turnEndingEventSchemaVersion) {
        for (const request of requests)
          await removeTerminalTurnSettlement(root, request.contextEventId);
        await countTerminalTurnSettlementDrops(root, "writer_below_schema_12", requests.length);
        return 0;
      }
      let failed: string | null = null;
      for (const request of requests) {
        try {
          if (await settleTurn(root, storage, request, now())) settled += 1;
          await removeTerminalTurnSettlement(root, request.contextEventId);
        } catch (error) {
          failed = detachedRunFailureCode(error);
          await recordTerminalTurnSettlementFailure(root, request);
        }
      }
      await terminalTurnSettlementFailures.keep(root, "request", failed, now());
    } finally {
      await storage.close();
    }
  } finally {
    await release();
  }
  return settled;
}
