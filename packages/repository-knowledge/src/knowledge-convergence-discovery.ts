import type { EventDraftV4 } from "@lervo/event-contract";
import type { ArtifactStore, OutboxStore } from "@lervo/storage-contract";

import { sha256, stableId } from "./integrity.js";
import {
  KNOWLEDGE_CONVERGENCE_DESTINATION,
  MAXIMUM_CONVERGENCE_OBLIGATIONS,
  type KnowledgeConvergenceBaseline,
  type KnowledgeConvergenceHost,
  type KnowledgeConvergenceInput,
} from "./knowledge-convergence-contract.js";
import type { KnowledgeConvergenceProjection } from "./knowledge-convergence-replay.js";
import {
  obligationOpening,
  openingAttention,
  reconcileUndoneObligation,
  undoneRepeatedlyStage,
} from "./knowledge-convergence-rewind.js";
import { convergenceEventId } from "./knowledge-convergence-settlement.js";
import {
  CONVERGENCE_DIGEST_REFERENCES_WRITABLE,
  loadConvergenceInput,
  openedConvergenceInput,
  putConvergenceInput,
} from "./knowledge-convergence-artifact.js";

/**
 * ADR-0847: the newest open obligation is the one this discovery supersedes. Its latest input
 * holds its progress, and the host decides which of it the successor keeps.
 */
async function carriedStageData(
  input: { artifacts: ArtifactStore; host: KnowledgeConvergenceHost },
  rows: readonly KnowledgeConvergenceProjection[],
  baseline: KnowledgeConvergenceBaseline,
): Promise<Record<string, unknown>> {
  const predecessor = rows.findLast((row) => row.outcome === null);
  if (predecessor === undefined || input.host.carriedStageData === undefined) return {};
  const latest = predecessor.latest?.payload;
  const hash =
    latest?.resultArtifactHash ??
    latest?.inputArtifactHash ??
    predecessor.baseline.payload.inputArtifactHash;
  const state = await loadConvergenceInput(
    input.artifacts,
    hash,
    baseline.projectId,
    predecessor.baseline.payload.obligationId,
  );
  return input.host.carriedStageData(state, baseline);
}

/** The terminal record of an open obligation that `successorId` replaces. */
function supersededOutcome(
  previous: KnowledgeConvergenceProjection,
  baseline: KnowledgeConvergenceBaseline,
  successorId: string,
  occurredAt: string,
): EventDraftV4 {
  const requested = previous.baseline;
  return {
    eventId: convergenceEventId([requested.payload.obligationId, "terminal"]),
    projectId: baseline.projectId,
    runId: requested.runId,
    sessionId: requested.sessionId,
    actor: { kind: "system" },
    schemaVersion: 4,
    policyVersion: baseline.policyHash,
    type: "repository.knowledge.convergence.recorded",
    occurredAt,
    payload: {
      obligationId: requested.payload.obligationId,
      originalEventId: requested.eventId,
      originalEventHash: requested.eventHash,
      scope: "baseline",
      terminalState: "superseded",
      snapshotHash: previous.latest?.payload.snapshotHash ?? requested.payload.sourceSnapshotHash,
      canonicalDispositionDigest: sha256("superseded"),
      normalizationCoverageDigest: sha256("superseded"),
      lifecycleReceiptDigest: sha256("superseded"),
      knowledgeSnapshotHash: null,
      successorId,
      failureCode: "source_bytes_changed",
      resolvedAt: occurredAt,
    },
  };
}

/**
 * Opens at most one obligation for the observed baseline and supersedes every older open one in
 * the same transaction. A current or already open matching obligation records nothing, except
 * that an open obligation whose own effects were undone restarts from its baseline, at most
 * three times (ADR-0600). A matching obligation that was superseded never runs again, so a
 * repository that returned to its bytes gets another one (ADR-0902).
 */
export async function discoverKnowledgeConvergenceObligation(
  input: {
    events: OutboxStore;
    artifacts: ArtifactStore;
    host: KnowledgeConvergenceHost;
    digestReferences?: boolean;
  },
  now: Date,
  replay: () => KnowledgeConvergenceProjection[],
): Promise<KnowledgeConvergenceBaseline> {
  const baseline = await input.host.discover();
  const rows = replay();
  const lastCurrent = rows.findLast((row) => row.outcome?.payload.terminalState === "current");
  if (
    lastCurrent?.outcome?.payload.snapshotHash === baseline.sourceSnapshotHash &&
    lastCurrent.baseline.payload.policyHash === baseline.policyHash &&
    lastCurrent.baseline.payload.delegationHash === baseline.delegationHash &&
    Object.values(baseline.debtCounts).every((count) => count === 0)
  )
    return baseline;
  const existing = rows.find(
    (row) =>
      row.outcome === null &&
      (row.latest?.payload.snapshotHash ?? row.baseline.payload.sourceSnapshotHash) ===
        baseline.sourceSnapshotHash &&
      row.baseline.payload.policyHash === baseline.policyHash &&
      row.baseline.payload.delegationHash === baseline.delegationHash,
  );
  if (existing !== undefined) return baseline;
  if (rows.filter((row) => row.outcome === null).length >= MAXIMUM_CONVERGENCE_OBLIGATIONS)
    return baseline;
  const firstId = stableId("kconv", {
    projectId: baseline.projectId,
    snapshot: baseline.sourceSnapshotHash,
    policy: baseline.policyHash,
    debt: baseline.debtDigest,
    delegation: baseline.delegationHash,
  });
  const opening = obligationOpening(input.events, firstId);
  if (opening.recorded) {
    await reconcileUndoneObligation({ ...input, rows, opening, baseline, now });
    return baseline;
  }
  const { obligationId } = opening;
  const eventId = convergenceEventId([obligationId, "baseline"]);
  const attention = await openingAttention({ ...input, opening, baseline });
  // ADR-0667: the form is chosen once per obligation, so every input it records hashes alike.
  const state: KnowledgeConvergenceInput = openedConvergenceInput(
    {
      schemaVersion: 1,
      obligationId,
      baseline,
      snapshotHash: baseline.sourceSnapshotHash,
      receipts: [],
      stageData: await carriedStageData(input, rows, baseline),
    },
    input.digestReferences ?? CONVERGENCE_DIGEST_REFERENCES_WRITABLE,
  );
  const artifact = await putConvergenceInput(input.artifacts, state);
  await input.host.assertCurrent(state);
  // Before the write lock, with no await in between: the capture reads the whole repository.
  input.host.assertSettlement(state);
  input.events.transact((transaction) => {
    input.host.assertSettlementAuthority(state);
    const opened = transaction.append({
      eventId,
      projectId: baseline.projectId,
      runId: `run_${sha256(obligationId).slice(7, 39)}`,
      sessionId: `ses_${sha256(`session:${obligationId}`).slice(7, 39)}`,
      actor: { kind: "system" },
      schemaVersion: 4,
      policyVersion: baseline.policyHash,
      type: "repository.knowledge.baseline.requested",
      occurredAt: now.toISOString(),
      payload: {
        obligationId,
        sourceSnapshotId: baseline.sourceSnapshotId,
        sourceSnapshotHash: baseline.sourceSnapshotHash,
        policyHash: baseline.policyHash,
        debtDigest: baseline.debtDigest,
        delegationHash: baseline.delegationHash,
        debtCounts: baseline.debtCounts,
        inputArtifactHash: artifact.contentHash,
        requestedAt: now.toISOString(),
      },
    });
    if (attention !== null)
      transaction.append(
        undoneRepeatedlyStage({
          predecessor: opened.event,
          obligationId,
          stage: "assessment",
          snapshotHash: baseline.sourceSnapshotHash,
          attemptCount: 0,
          inputArtifactHash: artifact.contentHash,
          resultArtifactHash: null,
          dependencyHash: attention.dependencyHash,
          occurredAt: now.toISOString(),
        }),
      );
    else if (
      transaction.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION) <
      MAXIMUM_CONVERGENCE_OBLIGATIONS
    )
      transaction.enqueue({
        eventId,
        destinationId: KNOWLEDGE_CONVERGENCE_DESTINATION,
        enqueuedAt: now.toISOString(),
      });
    for (const previous of rows.filter((row) => row.outcome === null))
      transaction.append(supersededOutcome(previous, baseline, obligationId, now.toISOString()));
  });
  return baseline;
}
