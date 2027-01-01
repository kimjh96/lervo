import { knowledgeConvergenceEventSchemaVersion } from "@lervo/event-contract";
import { convergenceStatus } from "./knowledge-convergence-status.js";
import { assertKnowledgeConvergenceInput } from "./knowledge-convergence-input.js";
import {
  convergenceRetryLimit,
  convergenceStageFailureRecord,
  MAXIMUM_CONVERGENCE_STAGE_ATTEMPTS,
  normalizedConvergenceFailure,
  settledConvergenceFailureState,
} from "./knowledge-convergence-failure.js";
import type { KnowledgeConvergenceStage } from "@lervo/schemas";
import type { ArtifactStore, OutboxStore } from "@lervo/storage-contract";

import { canonicalJson } from "./integrity.js";
import { assertRepositoryKnowledgeJobLease } from "./repository-knowledge-job-lease.js";
import {
  KNOWLEDGE_CONVERGENCE_DESTINATION,
  MAXIMUM_CONVERGENCE_OBLIGATIONS,
  type KnowledgeConvergenceHost,
  type KnowledgeConvergenceStageResult,
  type KnowledgeConvergenceStatus,
} from "./knowledge-convergence-contract.js";
import {
  memoizedKnowledgeConvergenceReplay,
  reconcileKnowledgeConvergenceOutbox,
  type KnowledgeConvergenceProjection,
} from "./knowledge-convergence-replay.js";
import { discoverKnowledgeConvergenceObligation } from "./knowledge-convergence-discovery.js";
import { costScopedConvergenceHost } from "./knowledge-convergence-cost-scope.js";
import { loadConvergenceInput, putConvergenceInput } from "./knowledge-convergence-artifact.js";
import {
  carriedAttempts,
  convergenceEventId,
  queuedConvergenceStage,
  settleKnowledgeConvergenceStage,
} from "./knowledge-convergence-settlement.js";

async function resumeDependencies(
  input: OwnerInput,
  now: Date,
  replay: () => KnowledgeConvergenceProjection[],
  discoveredSnapshotHash: string,
): Promise<void> {
  for (const row of replay()) {
    if (
      row.outcome !== null ||
      row.latest === null ||
      row.latest.payload.dependencyHash === null ||
      row.latest.payload.state === "queued"
    )
      continue;
    // ADR-0600: a stage that went stale reruns only once the repository is back at the bytes it
    // was bound to. At any other snapshot it would fail the same way, so discovery either opens a
    // successor or rewinds an obligation whose own effects were undone.
    const stale = row.latest.payload.state === "stale";
    // ADR-0820: a stage that waited for admission resumes with the attempts it had already failed,
    // so a failure that keeps returning between foreground turns still reaches its retry limit.
    const carries = stale || row.latest.payload.state === "waiting_authority";
    if (stale) {
      if (row.latest.payload.snapshotHash !== discoveredSnapshotHash) continue;
    } else if (await input.host.dependencyCurrent(row.latest.payload.dependencyHash)) continue;
    const hash = row.latest.payload.resultArtifactHash ?? row.latest.payload.inputArtifactHash;
    if (hash === null) continue;
    const draft = queuedConvergenceStage({
      predecessor: row.latest,
      obligationId: row.baseline.payload.obligationId,
      stage: row.latest.payload.stage,
      snapshotHash: row.latest.payload.snapshotHash,
      inputArtifactHash: hash,
      occurredAt: now.toISOString(),
      ...(carries ? { priorAttempts: row.latest.payload.attemptCount } : {}),
    });
    input.events.transact((transaction) => {
      transaction.append(draft);
      if (
        transaction.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION) <
        MAXIMUM_CONVERGENCE_OBLIGATIONS
      )
        transaction.enqueue({
          eventId: draft.eventId,
          destinationId: KNOWLEDGE_CONVERGENCE_DESTINATION,
          enqueuedAt: now.toISOString(),
        });
    });
  }
}

interface OwnerInput {
  events: OutboxStore;
  artifacts: ArtifactStore;
  workerId: string;
  writableEventSchemaVersion: number;
  host: KnowledgeConvergenceHost;
  now?: () => Date;
  maximumStages?: number;
  /** ADR-0574: asked between any two stages. When it returns true, this cycle runs no further one. */
  shouldStop?: () => boolean | Promise<boolean>;
  /**
   * ADR-0485: asked before a stage this cycle already ran, that is, before it starts another round.
   * When it returns true, the cycle ends there, so another repository waiting for the host's
   * full-cycle admission takes its turn. A round is not cut short: its earlier stages are bound to
   * the repository's present bytes, and the next change would discard them.
   */
  shouldYield?: () => boolean | Promise<boolean>;
  /**
   * ADR-0752: asked before every stage, the first included. When it returns false, the cycle
   * ends without claiming the next stage, which stays queued for a later cycle. The resident
   * passes whether its turn still has a provider call, so a stage never settles as waiting on
   * capacity that earlier work of the same turn spent. `stage` is null when it is not known which
   * stage the next delivery holds.
   */
  stageAdmitted?: (stage: KnowledgeConvergenceStage | null) => boolean | Promise<boolean>;
  /**
   * ADR-0667: whether an obligation opened in this cycle uses the digest-referenced form.
   * Absent means the reviewed `CONVERGENCE_DIGEST_REFERENCES_WRITABLE`.
   */
  digestReferences?: boolean;
  /**
   * Whether `error` says the host abandoned a repository scan for someone who waits, rather than
   * that the scan failed. Absent, every error of the closing scan fails the turn.
   */
  scanAbandoned?: (error: unknown) => boolean;
}

/**
 * The debt left after the stages. An abandoned scan leaves it unknown, with this turn's `opening`
 * count, which is from before the stages, as the last one made.
 */
async function closingDebt(
  input: OwnerInput,
  opening: NonNullable<KnowledgeConvergenceStatus["lastCountedDebt"]>,
): Promise<Pick<KnowledgeConvergenceStatus, "debtCounts" | "lastCountedDebt">> {
  try {
    return await input.host.discover();
  } catch (error) {
    if (input.scanAbandoned?.(error) !== true) throw error;
    return { debtCounts: null, lastCountedDebt: opening };
  }
}

/** How long acknowledged deliveries stay, how many newest stay longer, and the most one turn drops. */
const ACKNOWLEDGED_DELIVERIES = { keptDays: 7, keepMostRecent: 1_024, limit: 1_000 } as const;

/** Canonical stage handoffs survive pruning their acknowledged scheduling projections. */
function pruneAcknowledgedDeliveries(events: OutboxStore, now: Date): void {
  const { keptDays, ...bounds } = ACKNOWLEDGED_DELIVERIES;
  events.purgeAcknowledged({
    destinationId: KNOWLEDGE_CONVERGENCE_DESTINATION,
    before: new Date(now.getTime() - keptDays * 24 * 60 * 60_000).toISOString(),
    ...bounds,
  });
}

/** Startup, event wakeups, and the idle timer use this same provider-neutral durable owner. */
export async function processKnowledgeConvergence(
  input: OwnerInput,
): Promise<KnowledgeConvergenceStatus> {
  const now = input.now ?? (() => new Date());
  const scoped = costScopedConvergenceHost(input.host);
  input = { ...input, host: scoped.host };
  if (
    !Number.isSafeInteger(input.maximumStages ?? 8) ||
    (input.maximumStages ?? 8) < 1 ||
    (input.maximumStages ?? 8) > 8
  )
    throw new Error("The convergence stage budget is invalid.");
  if (input.writableEventSchemaVersion < knowledgeConvergenceEventSchemaVersion)
    return convergenceStatus(
      input,
      await input.host.discover(),
      now(),
      "reader_transition_required",
    );
  const replay = memoizedKnowledgeConvergenceReplay(input.events);
  const baseline = await discoverKnowledgeConvergenceObligation(input, now(), replay);
  const opening = { countedAt: now().toISOString(), debtCounts: baseline.debtCounts };
  const discoveredHead = input.events.latest()?.eventHash ?? null;
  let deliveries = 0;
  pruneAcknowledgedDeliveries(input.events, now());
  await resumeDependencies(input, now(), replay, baseline.sourceSnapshotHash);
  reconcileKnowledgeConvergenceOutbox(input.events, replay(), now().toISOString());
  const ran: (KnowledgeConvergenceStage | null)[] = [];
  while (ran.length < (input.maximumStages ?? 8)) {
    if (await stopsBeforeStage(input, ran, nextStage(replay()))) break;
    const [delivery] = input.events.claim({
      workerId: input.workerId,
      destinationId: KNOWLEDGE_CONVERGENCE_DESTINATION,
      claimedAt: now().toISOString(),
      leaseDurationMs: 60 * 60_000,
      limit: 1,
    });
    if (delivery === undefined) break;
    deliveries++;
    const row = replay().find(
      (item) => item.baseline.payload.obligationId === delivery.event.payload.obligationId,
    );
    if (clearsEndedObligation(input, delivery, now)) continue;
    if (row === undefined)
      throw new Error("The convergence continuation has no canonical baseline.");
    if ((row.latest ?? row.baseline).eventId !== delivery.event.eventId)
      throw new Error("The convergence continuation disagrees with canonical history.");
    const stage: KnowledgeConvergenceStage =
      delivery.event.type === "repository.knowledge.baseline.requested"
        ? "assessment"
        : (delivery.event.payload as { stage: KnowledgeConvergenceStage }).stage;
    // ADR-0600: a requeued stage counts the attempts its queued record carried forward.
    const attempts = delivery.attemptCount + carriedAttempts(delivery.event);
    scoped.enterStage(stage);
    const state = await loadConvergenceInput(
      input.artifacts,
      delivery.event.payload.inputArtifactHash as string,
      delivery.event.projectId,
      row.baseline.payload.obligationId,
    );
    const assertLease = () =>
      assertRepositoryKnowledgeJobLease({ events: input.events, delivery, now: now() });
    assertLease();
    let result: KnowledgeConvergenceStageResult;
    try {
      await assertKnowledgeConvergenceInput({
        value: state,
        baseline: row.baseline,
        artifacts: input.artifacts,
      });
      const prepared = (await input.host.prepareStage?.(stage, state)) ?? null;
      assertLease();
      if (prepared !== null) result = prepared;
      else {
        await input.host.assertCurrent(state);
        assertLease();
        if (attempts > MAXIMUM_CONVERGENCE_STAGE_ATTEMPTS)
          throw Object.assign(new Error("Retry ceiling reached."), {
            code: "knowledge_retry_exhausted",
          });
        result = await input.host.runStage(stage, state, assertLease);
        assertLease();
      }
      await assertKnowledgeConvergenceInput({
        value: result.input,
        baseline: row.baseline,
        artifacts: input.artifacts,
        expected: state,
      });
      await input.host.assertCurrent(result.input);
      assertLease();
    } catch (error) {
      assertLease();
      const code = normalizedConvergenceFailure(error);
      const retryLimit = convergenceRetryLimit(code);
      // ADR-0820: the limit counts the attempts the queued record carried, not only this delivery's.
      if (retryLimit !== null && attempts < retryLimit) {
        const delay = Math.min(60 * 60_000, 60_000 * 2 ** (attempts - 1));
        input.events.reschedule({
          eventId: delivery.event.eventId,
          destinationId: KNOWLEDGE_CONVERGENCE_DESTINATION,
          workerId: input.workerId,
          failedAt: now().toISOString(),
          availableAt: new Date(now().getTime() + delay).toISOString(),
          failureCode: code,
        });
        break;
      }
      const dependency = await input.artifacts.put(
        canonicalJson(
          convergenceStageFailureRecord({
            code,
            error,
            evaluationContract: input.host.evaluationContract,
            state,
            stage,
            now: now(),
          }),
        ),
      );
      result = failedStageResult(code, attempts, state, dependency.contentHash);
    }
    const stored = await putConvergenceInput(input.artifacts, result.input);
    assertLease();
    // The settlement takes its own exact capture right before its write lock; an earlier
    // observation here would guard no effect of its own.
    settleKnowledgeConvergenceStage({
      events: input.events,
      delivery,
      row,
      workerId: input.workerId,
      stage,
      result,
      resultArtifactHash: stored.contentHash,
      now,
      // ADR-0820: a wait for admission proves nothing about the stage, so it spends no attempt.
      attempts: result.state === "waiting_authority" ? attempts - 1 : attempts,
      host: input.host,
    });
    ran.push(result.madeReady === true ? null : stage);
  }
  // Without a delivery or a durable append, the opening observation still describes this cycle.
  const unchanged =
    deliveries === 0 && (input.events.latest()?.eventHash ?? null) === discoveredHead;
  return convergenceStatus(
    input,
    unchanged ? baseline : await closingDebt(input, opening),
    now(),
    "ready",
    replay(),
  );
}

/** Decides how a stage that will not be retried settles: what its failure code says it waits for. */
function failedStageResult(
  code: string,
  attempts: number,
  input: KnowledgeConvergenceStageResult["input"],
  dependencyHash: string,
): KnowledgeConvergenceStageResult {
  const exhausted = attempts >= MAXIMUM_CONVERGENCE_STAGE_ATTEMPTS;
  return {
    state:
      code === "source_bytes_changed" && exhausted
        ? "attention_required"
        : settledConvergenceFailureState(code),
    input,
    assignmentId: null,
    leaseGeneration: null,
    failureCode: exhausted ? "knowledge_retry_exhausted" : code,
    dependencyHash,
    nextStage: null,
  };
}

/** Acknowledges a delivery whose obligation already ended. ADR-0893: that is not a stage. */
function clearsEndedObligation(
  input: OwnerInput,
  delivery: ReturnType<OutboxStore["claim"]>[number],
  now: () => Date,
): boolean {
  const terminal = input.events.get(
    convergenceEventId([delivery.event.payload.obligationId, "terminal"]),
  );
  if (terminal?.type !== "repository.knowledge.convergence.recorded") return false;
  input.events.transact((transaction) => {
    assertRepositoryKnowledgeJobLease({ events: input.events, delivery, now: now() });
    transaction.acknowledge({
      eventId: delivery.event.eventId,
      destinationId: KNOWLEDGE_CONVERGENCE_DESTINATION,
      workerId: input.workerId,
      acknowledgedAt: now().toISOString(),
    });
  });
  return true;
}

/** The stage the next delivery holds, or null when no obligation or more than one has one queued. */
function nextStage(
  rows: readonly KnowledgeConvergenceProjection[],
): KnowledgeConvergenceStage | null {
  const queued = rows.filter(
    (row) => row.outcome === null && (row.latest === null || row.latest.payload.state === "queued"),
  );
  if (queued.length !== 1) return null;
  return queued[0]!.latest?.payload.stage ?? "assessment";
}

/**
 * An upgrade, or a hold past its bound, stops the cycle between any two stages; ADR-0485 gives way only before another round,
 * and also when the next stage is unknown; ADR-0752 admits every stage, the first included. `null` in
 * `ran` is a stage that only made the repository ready for itself.
 */
async function stopsBeforeStage(
  input: OwnerInput,
  ran: readonly (KnowledgeConvergenceStage | null)[],
  next: KnowledgeConvergenceStage | null,
): Promise<boolean> {
  if (ran.length > 0 && (await input.shouldStop?.()) === true) return true;
  const startsRound = ran.length > 0 && (next === null || ran.includes(next));
  if (startsRound && (await input.shouldYield?.()) === true) return true;
  return (await input.stageAdmitted?.(next)) === false;
}

/**
 * Read-only status never creates a baseline, a provider call or document effect. `rows` is a replay
 * the caller already holds; without it the ledger is replayed here.
 */
export function inspectKnowledgeConvergenceStatus(input: {
  events: OutboxStore;
  baseline: Pick<KnowledgeConvergenceStatus, "debtCounts" | "lastCountedDebt">;
  writableEventSchemaVersion: number;
  rows?: readonly KnowledgeConvergenceProjection[];
  now?: Date;
}): KnowledgeConvergenceStatus {
  return convergenceStatus(
    input,
    input.baseline,
    input.now ?? new Date(),
    input.writableEventSchemaVersion < knowledgeConvergenceEventSchemaVersion
      ? "reader_transition_required"
      : "ready",
    input.rows,
  );
}
