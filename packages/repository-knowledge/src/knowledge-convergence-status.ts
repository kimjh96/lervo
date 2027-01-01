import type { EventEnvelope } from "@lervo/schemas";
import type { OutboxStore } from "@lervo/storage-contract";
import {
  CONVERGENCE_BASELINE_REQUESTED,
  type KnowledgeConvergenceStatus,
} from "./knowledge-convergence-contract.js";
import { convergenceRetryLimit } from "./knowledge-convergence-failure.js";
import { carriedAttempts } from "./knowledge-convergence-settlement.js";
import {
  replayKnowledgeConvergence,
  type KnowledgeConvergenceProjection,
} from "./knowledge-convergence-replay.js";

type OpenedObligation = Pick<KnowledgeConvergenceProjection["baseline"], "occurredAt" | "payload">;

/** The debt an obligation was opened with, and when it was counted; nothing without one. */
function countedAtOpening(
  opened: OpenedObligation | undefined,
): Pick<KnowledgeConvergenceStatus, "lastCountedDebt"> {
  return opened === undefined
    ? {}
    : {
        lastCountedDebt: {
          countedAt: opened.occurredAt,
          debtCounts: opened.payload.debtCounts,
        },
      };
}

/**
 * An earlier status as it reads for somebody who did not count: its debt is unknown now, and the
 * newest count stands beside it with its time, be it the one observed then or the one of an
 * obligation opened since. Without this a turn that ended inside its look repeated an old count as
 * if it were today's. A reader that opens no event store passes `null` and knows only the observed
 * count.
 */
export function uncountedConvergenceStatus(
  events: Pick<OutboxStore, "listNewestFirst"> | null,
  earlier: { status: KnowledgeConvergenceStatus; observedAt: string },
): KnowledgeConvergenceStatus {
  const { debtCounts, lastCountedDebt, ...status } = earlier.status;
  const [opened] =
    events?.listNewestFirst?.({ types: [CONVERGENCE_BASELINE_REQUESTED], limit: 1 }) ?? [];
  const observed =
    debtCounts === null ? lastCountedDebt : { countedAt: earlier.observedAt, debtCounts };
  const newest = [
    observed,
    countedAtOpening(opened as OpenedObligation | undefined).lastCountedDebt,
  ]
    .filter((count) => count !== undefined)
    .sort((left, right) => Date.parse(right.countedAt) - Date.parse(left.countedAt))[0];
  return {
    ...status,
    debtCounts: null,
    ...(newest === undefined ? {} : { lastCountedDebt: newest }),
  };
}

export function convergenceStatus(
  input: { events: OutboxStore },
  baseline: Pick<KnowledgeConvergenceStatus, "debtCounts" | "lastCountedDebt">,
  now: Date,
  transport: KnowledgeConvergenceStatus["transport"],
  rows: readonly KnowledgeConvergenceProjection[] = replayKnowledgeConvergence(input.events),
): KnowledgeConvergenceStatus {
  const active = rows.filter((row) => row.outcome === null);
  const oldest = active[0];
  const latestCurrent = rows.findLast(
    (row) => row.outcome?.payload.terminalState === "current",
  )?.outcome;
  const row: KnowledgeConvergenceProjection | undefined = oldest;
  const event: EventEnvelope | undefined = row?.latest ?? row?.baseline;
  const delivery =
    event === undefined ? null : input.events.getOutbox(event.eventId, "knowledge:convergence");
  const state: KnowledgeConvergenceStatus["state"] =
    row === undefined
      ? "idle"
      : delivery?.status === "leased" && Date.parse(delivery.lease?.expiresAt ?? "") > now.getTime()
        ? "running"
        : delivery?.lastFailure !== null && delivery?.lastFailure !== undefined
          ? "retry_scheduled"
          : (row.latest?.payload.state ?? "queued");
  return {
    transport,
    debtCounts: baseline.debtCounts,
    ...(baseline.debtCounts !== null
      ? {}
      : baseline.lastCountedDebt === undefined
        ? countedAtOpening(rows.at(-1)?.baseline)
        : { lastCountedDebt: baseline.lastCountedDebt }),
    outstanding: active.length,
    oldestAgeMilliseconds:
      oldest === undefined
        ? null
        : Math.max(0, now.getTime() - Date.parse(oldest.baseline.occurredAt)),
    activeStage: row === undefined ? null : (row.latest?.payload.stage ?? "assessment"),
    state,
    reason:
      delivery?.lastFailure?.code ??
      (event?.payload.failureCode as string | null | undefined) ??
      null,
    ...(state === "retry_scheduled" && delivery !== null
      ? {
          retry: {
            // ADR-0820: the count the retry limit is checked against.
            attemptCount: delivery.attemptCount + carriedAttempts(delivery.event),
            attemptLimit: convergenceRetryLimit(delivery.lastFailure!.code),
            nextAttemptAt: delivery.availableAt,
          },
        }
      : {}),
    lastVerifiedCurrency:
      latestCurrent === undefined || latestCurrent === null
        ? null
        : {
            obligationId: latestCurrent.payload.obligationId,
            snapshotHash: latestCurrent.payload.snapshotHash,
            resolvedAt: latestCurrent.payload.resolvedAt,
          },
  };
}
