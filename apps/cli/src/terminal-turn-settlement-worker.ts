// The detached worker that records turns which ended without a Stop hook (event schema 12). A hook
// wrote a settlement request; this records `terminal.turn.observed` with the turn's `ending` and
// `completionResult: not_checked`, its repository change, its skill assessment, and its governance check.
import {
  turnEndingEventSchemaVersion,
  turnKnowledgeLinkEventSchemaVersion,
  writerEventSchemaVersion,
  repositoryChangeEventSchemaVersion,
} from "@lervo/event-contract";
import type { RepositorySnapshot } from "@lervo/orchestrator";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  planRepositoryChangeInRepository,
  sha256,
} from "@lervo/repository-knowledge";
import {
  detachedRunFailureCode,
  enqueueTerminalSkillTurn,
  readRepositoryKnowledgeJobAdmission,
} from "@lervo/repository-knowledge-runtime";

import { terminalEventDraft } from "./terminal-event-coordinates.js";
import { inspectTerminalLifecycle } from "./terminal-lifecycle-inspection.js";
import { readPreparedRepositorySnapshot } from "./terminal-prepared-snapshot.js";
import { appendTerminalRepositoryChange } from "./terminal-repository-change.js";
import { gitHeadRevision } from "./terminal-repository-revision.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { owedTurnCheck, recordSettledTurnGovernance } from "./terminal-settled-turn-governance.js";
import { preparedTurnExpectationFromContext } from "./terminal-turn-observation.js";
import { writableTurnKnowledgeLink } from "./terminal-turn-knowledge-link.js";
import {
  listTerminalTurnSettlements,
  removeTerminalTurnSettlement,
  rewriteTerminalTurnSettlement,
  settledTerminalTurnEventId,
  type OwedTurnCheck,
  type TerminalTurnSettlementRequest,
} from "./terminal-turn-settlement.js";
import { settledTurnCheckout } from "./terminal-turn-settlement-checkout.js";
import {
  acquireTerminalTurnSettlementLease,
  countTerminalTurnSettlementDrops,
  recordTerminalTurnSettlementFailure,
} from "./terminal-turn-settlement-lease.js";
import { terminalTurnSettlementFailures } from "./terminal-turn-settlement-failures.js";
import { selectedTerminalDocuments } from "./terminal-turn-selection.js";
import { terminalTurnAlreadyObserved } from "./terminal-unobserved-turn-end.js";
import { inspectRecordedWorkstream } from "./workstream-first-history.js";

/**
 * Records the turn `request` names, unless it was recorded already or its context is gone. Returns
 * whether it recorded one. The repository revisions and change come from the two prepared
 * snapshots, so they do not move with what the next turn does meanwhile. `lifecycleStatus` is the
 * only part that reads live state: the lifecycle observed when the turn was settled.
 *
 * The check the turn owes goes through `keepOwedCheck` before the turn is recorded, so an attempt
 * that finds the turn recorded knows from its request alone whether the check is still to do.
 */
async function settleTurn(
  root: string,
  storage: ProjectStorage,
  requested: TerminalTurnSettlementRequest,
  now: Date,
  keepOwedCheck: (owedCheck: OwedTurnCheck) => Promise<void>,
): Promise<boolean> {
  const eventId = settledTerminalTurnEventId(requested.contextEventId);
  const context = storage.events.get(requested.contextEventId);
  if (context === null || context.type !== "terminal.context.prepared") return false;
  if (storage.events.get(eventId) !== null) {
    if (requested.owedCheck !== undefined)
      await recordSettledTurnGovernance({
        root,
        storage,
        request: requested,
        context,
        owedCheck: requested.owedCheck,
      });
    return false;
  }
  const readSeq = storage.events.latestSeq?.() ?? context.seq;
  if (terminalTurnAlreadyObserved(storage, context)) return false;
  const payload = context.payload as Record<string, unknown>;
  const { turn: request, untold } = await settledTurnCheckout(requested);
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
  // The lifecycle inspection names a workstream problem; the turn is recorded all the same.
  const { snapshot: finalWorkstream } = await inspectRecordedWorkstream(storage, executionRoot);
  const occurredAt = now.toISOString();
  const change = await storedRepositoryChange({
    root,
    storage,
    linked,
    eventId,
    before,
    after,
    occurredAt,
  });
  const admission = await readRepositoryKnowledgeJobAdmission(root);
  const coordinates = {
    runId: context.runId,
    sessionId: context.sessionId,
    providerSessionDigest: request.providerSessionDigest,
    providerTurnDigest:
      typeof payload.providerTurnDigest === "string" ? payload.providerTurnDigest : null,
  };
  const selected = selectedTerminalDocuments(storage.events, context);
  const owedCheck = await owedTurnCheck({
    request,
    context,
    before,
    after,
    changed,
    endedAt: turnEndedAt(request, now),
    untold,
  });
  if (owedCheck !== null) await keepOwedCheck(owedCheck);
  const binding = expectation.workspaceBinding;
  const knowledgeLink = writableTurnKnowledgeLink(
    request.knowledgeLink ?? null,
    writerEventSchemaVersion(storage.writableEventSchemaVersion),
  );
  const recorded = storage.events.transact((transaction) => {
    // Read again under the write lock: the turn's own late Stop may have recorded it meanwhile.
    if (terminalTurnAlreadyObserved(storage, context, readSeq)) return false;
    const draft = terminalEventDraft({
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
        ...(knowledgeLink === null ? {} : { knowledgeLink }),
      },
    });
    transaction.append(
      knowledgeLink === null
        ? { ...draft, schemaVersion: turnEndingEventSchemaVersion }
        : { ...draft, schemaVersion: turnKnowledgeLinkEventSchemaVersion },
    );
    if (change !== null)
      appendTerminalRepositoryChange(transaction, {
        projectId: storage.manifest.projectId,
        coordinates,
        provider: request.provider,
        occurredAt,
        change,
        admission,
      });
    return true;
  });
  if (!recorded) return false;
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
  if (owedCheck !== null)
    await recordSettledTurnGovernance({ root, storage, request, context, owedCheck });
  return true;
}

/** The turn's repository change with its manifest stored, or null when it has none to record. */
async function storedRepositoryChange(input: {
  root: string;
  storage: ProjectStorage;
  /** A linked worktree's branch changes are not the repository's (ADR-0633). */
  linked: boolean;
  eventId: string;
  before: RepositorySnapshot | null;
  after: RepositorySnapshot | null;
  occurredAt: string;
}) {
  const { root, storage, linked, eventId, before, after, occurredAt } = input;
  if (
    linked ||
    before === null ||
    after === null ||
    before.revision === after.revision ||
    writerEventSchemaVersion(storage.writableEventSchemaVersion) <
      repositoryChangeEventSchemaVersion
  )
    return null;
  const change = await planRepositoryChangeInRepository({
    repositoryRoot: root,
    projectId: storage.manifest.projectId,
    sourceKind: "terminal_turn",
    sourceEventId: eventId,
    before,
    after,
    occurredAt,
  });
  if (change === null) return null;
  const stored = await storage.artifacts.put(change.manifestContent);
  if (stored.contentHash !== change.payload.sourceManifest.contentHash)
    throw new Error("The repository change manifest differs from its stored artifact.");
  return change;
}

/** A turn whose end the worker captures itself ended, for its check, at that capture. */
function turnEndedAt(request: TerminalTurnSettlementRequest, now: Date): Date {
  return request.afterObservationId === null ? now : new Date(request.requestedAt);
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
      if (
        writerEventSchemaVersion(storage.writableEventSchemaVersion) < turnEndingEventSchemaVersion
      ) {
        for (const request of requests)
          await removeTerminalTurnSettlement(root, request.contextEventId);
        await countTerminalTurnSettlementDrops(root, "writer_below_schema_12", requests.length);
        return 0;
      }
      let failed: string | null = null;
      for (const request of requests) {
        let kept = request;
        try {
          const recorded = await settleTurn(root, storage, request, now(), async (owedCheck) => {
            kept = { ...request, owedCheck };
            await rewriteTerminalTurnSettlement(root, kept);
          });
          if (recorded) settled += 1;
          await removeTerminalTurnSettlement(root, request.contextEventId);
        } catch (error) {
          failed = detachedRunFailureCode(error);
          await recordTerminalTurnSettlementFailure(root, kept);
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
