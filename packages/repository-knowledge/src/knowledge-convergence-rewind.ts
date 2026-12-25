import type { EventDraftV4 } from "@lervo/event-contract";
import type { KnowledgeConvergenceStage } from "@lervo/schemas";
import type { ArtifactStore, OutboxDelivery, OutboxStore } from "@lervo/storage-contract";

import { canonicalJson, stableId } from "./integrity.js";
import {
  KNOWLEDGE_CONVERGENCE_DESTINATION,
  MAXIMUM_CONVERGENCE_OBLIGATIONS,
  type KnowledgeConvergenceBaseline,
  type KnowledgeConvergenceHost,
} from "./knowledge-convergence-contract.js";
import { KNOWLEDGE_STAGE_FAILURE_EVALUATION_CONTRACT } from "./knowledge-convergence-failure.js";
import type { KnowledgeConvergenceProjection } from "./knowledge-convergence-replay.js";
import { loadConvergenceInput, putConvergenceInput } from "./knowledge-convergence-artifact.js";
import { convergenceEventId, queuedConvergenceStage } from "./knowledge-convergence-settlement.js";

/**
 * ADR-0600: how often one obligation may restart after its own effects were undone. While an
 * obligation is open, an owner who deliberately reverts its commit looks exactly like a sync reset,
 * so this cap is what stops Lervo from re-applying work the owner reverted.
 */
export const MAXIMUM_OBLIGATION_REWINDS = 3;

/** The attention an obligation settles with once its effects were undone too often. */
export const KNOWLEDGE_EFFECT_UNDONE_REPEATEDLY = "knowledge_effect_undone_repeatedly";

/** The obligation that discovery opens, or finds already recorded, for one observed baseline. */
export interface ObligationOpening {
  obligationId: string;
  /** The obligation is already in the history and was not superseded. */
  recorded: boolean;
  /** Superseded obligations of the same baseline, oldest first. */
  earlier: readonly string[];
  /** How many of `earlier` were superseded after their own commits, which these bytes undo. */
  undone: number;
}

/**
 * ADR-0902: a superseded obligation never runs again, so a repository that returns to its bytes needs another
 * one. Each opening has its own id, derived from the first and its place in the sequence. The walk
 * reads two events for each earlier return to exactly this baseline, not the history.
 */
export function obligationOpening(events: OutboxStore, firstId: string): ObligationOpening {
  const earlier: string[] = [];
  let undone = 0;
  for (;;) {
    const obligationId =
      earlier.length === 0
        ? firstId
        : stableId("kconv", { first: firstId, opening: earlier.length });
    const baseline = events.get(convergenceEventId([obligationId, "baseline"]));
    if (baseline === null) return { obligationId, recorded: false, earlier, undone };
    const terminal = events.get(convergenceEventId([obligationId, "terminal"]));
    const outcome = terminal?.payload as
      { terminalState?: unknown; snapshotHash?: unknown } | undefined;
    if (outcome?.terminalState !== "superseded")
      return { obligationId, recorded: true, earlier, undone };
    if (
      outcome.snapshotHash !==
      (baseline.payload as { sourceSnapshotHash: string }).sourceSnapshotHash
    )
      undone++;
    earlier.push(obligationId);
  }
}

/**
 * ADR-0902: the attention a new opening settles with, or null when it may run. Superseding an
 * obligation must not reset the count of undone effects, or work the owner reverted would be
 * applied again each time the repository passes through other bytes.
 */
export async function openingAttention(input: {
  events: OutboxStore;
  artifacts: ArtifactStore;
  host: Pick<KnowledgeConvergenceHost, "evaluationContract">;
  opening: ObligationOpening;
  baseline: KnowledgeConvergenceBaseline;
}): Promise<{ dependencyHash: string } | null> {
  if (input.opening.undone === 0) return null;
  const rewinds = countObligationRewinds(input.events, input.opening.earlier);
  if (input.opening.undone + rewinds <= MAXIMUM_OBLIGATION_REWINDS) return null;
  return {
    dependencyHash: await undoneRepeatedlyDependency(input, input.opening.undone + rewinds),
  };
}

/** Attention needs a dependency (event contract). It is bound to the bytes the repository is at. */
async function undoneRepeatedlyDependency(
  input: {
    artifacts: ArtifactStore;
    host: Pick<KnowledgeConvergenceHost, "evaluationContract">;
    baseline: KnowledgeConvergenceBaseline;
  },
  rewinds: number,
): Promise<string> {
  const dependency = await input.artifacts.put(
    canonicalJson({
      schemaVersion: 1,
      kind: "stage_failure",
      code: KNOWLEDGE_EFFECT_UNDONE_REPEATEDLY,
      evaluationContract:
        input.host.evaluationContract ?? KNOWLEDGE_STAGE_FAILURE_EVALUATION_CONTRACT,
      snapshotHash: input.baseline.sourceSnapshotHash,
      delegationHash: input.baseline.delegationHash,
      evidenceHash: null,
      rewinds,
    }),
  );
  return dependency.contentHash;
}

/** The record that stops an obligation whose effects were undone too often. */
export function undoneRepeatedlyStage(input: {
  predecessor: OutboxDelivery["event"];
  obligationId: string;
  stage: KnowledgeConvergenceStage;
  snapshotHash: string;
  attemptCount: number;
  inputArtifactHash: string | null;
  resultArtifactHash: string | null;
  dependencyHash: string;
  occurredAt: string;
}): EventDraftV4 {
  const { predecessor } = input;
  return {
    eventId: convergenceEventId([predecessor.eventId, KNOWLEDGE_EFFECT_UNDONE_REPEATEDLY]),
    projectId: predecessor.projectId,
    runId: predecessor.runId,
    sessionId: predecessor.sessionId,
    actor: { kind: "system" },
    schemaVersion: 4,
    policyVersion: predecessor.policyVersion,
    type: "repository.knowledge.stage.recorded",
    occurredAt: input.occurredAt,
    payload: {
      obligationId: input.obligationId,
      predecessorEventId: predecessor.eventId,
      predecessorEventHash: predecessor.eventHash,
      stage: input.stage,
      state: "attention_required",
      snapshotHash: input.snapshotHash,
      assignmentId: null,
      leaseGeneration: null,
      attemptCount: input.attemptCount,
      inputArtifactHash: input.inputArtifactHash,
      resultArtifactHash: input.resultArtifactHash,
      nextObligationId: null,
      dependencyHash: input.dependencyHash,
      failureCode: KNOWLEDGE_EFFECT_UNDONE_REPEATEDLY,
      occurredAt: input.occurredAt,
    },
  };
}

/**
 * ADR-0600: the repository is back at this obligation's own baseline bytes while its latest stage
 * went stale at a later snapshot, so a reset undid the commits it made. Its id is the one discovery
 * would open again, so the obligation restarts at assessment from its baseline input, marked with
 * the restart's number (ADR-0967). After `MAXIMUM_OBLIGATION_REWINDS` restarts it settles as
 * attention instead and records nothing more.
 */
export async function reconcileUndoneObligation(input: {
  events: OutboxStore;
  host: Pick<KnowledgeConvergenceHost, "evaluationContract">;
  artifacts: ArtifactStore;
  rows: readonly KnowledgeConvergenceProjection[];
  opening: ObligationOpening;
  baseline: KnowledgeConvergenceBaseline;
  now: Date;
}): Promise<void> {
  const { obligationId } = input.opening;
  const row = input.rows.find((item) => item.baseline.payload.obligationId === obligationId);
  const latest = row?.latest ?? null;
  if (
    row === undefined ||
    row.outcome !== null ||
    latest === null ||
    latest.payload.state !== "stale" ||
    latest.payload.snapshotHash === input.baseline.sourceSnapshotHash ||
    row.baseline.payload.sourceSnapshotHash !== input.baseline.sourceSnapshotHash
  )
    return;
  const occurredAt = input.now.toISOString();
  const rewinds =
    input.opening.undone +
    countObligationRewinds(input.events, [...input.opening.earlier, obligationId]);
  if (rewinds >= MAXIMUM_OBLIGATION_REWINDS) {
    const dependencyHash = await undoneRepeatedlyDependency(input, rewinds);
    input.events.transact((transaction) => {
      transaction.append(
        undoneRepeatedlyStage({
          predecessor: latest,
          obligationId,
          stage: latest.payload.stage,
          snapshotHash: latest.payload.snapshotHash,
          attemptCount: latest.payload.attemptCount,
          inputArtifactHash: latest.payload.inputArtifactHash,
          resultArtifactHash: latest.payload.resultArtifactHash,
          dependencyHash,
          occurredAt,
        }),
      );
    });
    return;
  }
  // The evidence marks the queued record as a rewind, so the next one can count it.
  const evidence = await input.artifacts.put(
    canonicalJson({
      schemaVersion: 1,
      kind: "obligation_rewind",
      rewind: rewinds + 1,
      undoneSnapshotHash: latest.payload.snapshotHash,
      baselineSnapshotHash: input.baseline.sourceSnapshotHash,
    }),
  );
  // ADR-0967: a stage's stored result is reused by its input's hash. The restart needs inputs of its
  // own, or the undone effects would be reported as done again without running.
  const opened = await loadConvergenceInput(
    input.artifacts,
    row.baseline.payload.inputArtifactHash,
    row.baseline.projectId,
    obligationId,
  );
  const restarted = await putConvergenceInput(input.artifacts, {
    ...opened,
    stageData: { ...opened.stageData, obligationRewind: rewinds + 1 },
  });
  const draft = queuedConvergenceStage({
    predecessor: latest,
    obligationId,
    stage: "assessment",
    snapshotHash: input.baseline.sourceSnapshotHash,
    inputArtifactHash: restarted.contentHash,
    occurredAt,
    priorAttempts: latest.payload.attemptCount,
  });
  input.events.transact((transaction) => {
    transaction.append({
      ...draft,
      payload: { ...draft.payload, dependencyHash: evidence.contentHash },
    });
    if (
      transaction.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION) <
      MAXIMUM_CONVERGENCE_OBLIGATIONS
    )
      transaction.enqueue({
        eventId: draft.eventId,
        destinationId: KNOWLEDGE_CONVERGENCE_DESTINATION,
        enqueuedAt: occurredAt,
      });
  });
}

/**
 * Rewinds these obligations already made. A rewind is its only queued stage record that names a
 * dependency: other queued handoffs carry none. Discovery reads this only when a rewind is due.
 */
function countObligationRewinds(events: OutboxStore, obligationIds: readonly string[]): number {
  const counted = new Set<unknown>(obligationIds);
  let count = 0;
  let afterSeq = 0;
  for (;;) {
    const page = events.list({
      afterSeq,
      limit: 1_000,
      types: ["repository.knowledge.stage.recorded"],
    });
    if (page.length === 0) return count;
    for (const event of page) {
      afterSeq = event.seq;
      const payload = event.payload as {
        obligationId?: unknown;
        state?: unknown;
        dependencyHash?: unknown;
      };
      if (
        event.type === "repository.knowledge.stage.recorded" &&
        counted.has(payload.obligationId) &&
        payload.state === "queued" &&
        typeof payload.dependencyHash === "string"
      )
        count++;
    }
  }
}
