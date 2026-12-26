import type {
  EventEnvelope,
  RepositoryKnowledgeBaselineRequestedEventPayload,
  RepositoryKnowledgeStageRecordedEventPayload,
  RepositoryKnowledgeConvergenceRecordedEventPayload,
} from "@lervo/schemas";
import type { OutboxStore } from "@lervo/storage-contract";

import {
  CONVERGENCE_BASELINE_REQUESTED,
  CONVERGENCE_OUTCOME_RECORDED,
  CONVERGENCE_STAGE_RECORDED,
  KNOWLEDGE_CONVERGENCE_DESTINATION,
  MAXIMUM_CONVERGENCE_OBLIGATIONS,
} from "./knowledge-convergence-contract.js";

export interface KnowledgeConvergenceProjection {
  baseline: EventEnvelope & { payload: RepositoryKnowledgeBaselineRequestedEventPayload };
  latest: (EventEnvelope & { payload: RepositoryKnowledgeStageRecordedEventPayload }) | null;
  outcome: (EventEnvelope & { payload: RepositoryKnowledgeConvergenceRecordedEventPayload }) | null;
}

const CONVERGENCE_EVENT_TYPES = [
  CONVERGENCE_BASELINE_REQUESTED,
  CONVERGENCE_STAGE_RECORDED,
  CONVERGENCE_OUTCOME_RECORDED,
] as const;
/** How many events one read of the store asks for. */
const EVENT_PAGE = 1_000;

/** The replayed rows, read only when a caller needs them, so readers can share one replay. */
export type KnowledgeConvergenceReplay = () => readonly KnowledgeConvergenceProjection[];

/** Where a replay stopped, so the next one reads only what was recorded since. */
export interface KnowledgeConvergenceReplayState {
  readonly active: ReadonlyMap<string, KnowledgeConvergenceProjection>;
  readonly lastCurrent: KnowledgeConvergenceProjection | null;
  /** The last convergence event folded, or null when the store held none. */
  readonly anchor: { readonly eventId: string; readonly seq: number } | null;
}

/**
 * Paged canonical replay needs no retained acknowledged queue row or mutable cursor. The type
 * filter only narrows the pages; a store that ignores it still yields the same projection.
 */
export function replayKnowledgeConvergence(events: OutboxStore): KnowledgeConvergenceProjection[] {
  return resumeKnowledgeConvergenceReplay(events, null).rows;
}

/**
 * The open obligation a baseline event began, or null once it ended or when the store holds no such
 * baseline. Every record of an obligation carries its baseline's run, so only that run is read.
 */
export function replayOpenKnowledgeConvergenceObligation(
  events: OutboxStore,
  baselineEventId: string,
): KnowledgeConvergenceProjection | null {
  const baseline = events.get(baselineEventId);
  if (baseline?.type !== CONVERGENCE_BASELINE_REQUESTED) return null;
  const { active } = foldConvergenceEvents(events, null, baseline.runId).state;
  const { obligationId } = (baseline as KnowledgeConvergenceProjection["baseline"]).payload;
  return active.get(obligationId) ?? null;
}

/**
 * The same rows as a full replay, read from where `previous` stopped. A store whose anchor event is
 * gone or moved was replaced, so it is read from the start. `previous` itself never changes.
 */
export function resumeKnowledgeConvergenceReplay(
  events: OutboxStore,
  previous: KnowledgeConvergenceReplayState | null,
): { rows: KnowledgeConvergenceProjection[]; state: KnowledgeConvergenceReplayState } {
  const resumed =
    previous?.anchor != null && events.get(previous.anchor.eventId)?.seq === previous.anchor.seq
      ? previous
      : null;
  return foldConvergenceEvents(events, resumed);
}

/** Folds the convergence events after `resumed` into rows: all of them, or those of one run. */
function foldConvergenceEvents(
  events: OutboxStore,
  resumed: KnowledgeConvergenceReplayState | null,
  runId?: string,
): { rows: KnowledgeConvergenceProjection[]; state: KnowledgeConvergenceReplayState } {
  const active = new Map(resumed?.active);
  let lastCurrent = resumed?.lastCurrent ?? null;
  let anchor = resumed?.anchor ?? null;
  let afterSeq = anchor?.seq ?? 0;
  for (;;) {
    const page = events.list({
      afterSeq,
      limit: EVENT_PAGE,
      types: CONVERGENCE_EVENT_TYPES,
      ...(runId === undefined ? {} : { runId }),
    });
    if (page.length === 0) break;
    for (const event of page) {
      afterSeq = event.seq;
      anchor = { eventId: event.eventId, seq: event.seq };
      if (event.type === CONVERGENCE_BASELINE_REQUESTED) {
        const baseline = event as KnowledgeConvergenceProjection["baseline"];
        if (
          active.has(baseline.payload.obligationId) ||
          active.size >= MAXIMUM_CONVERGENCE_OBLIGATIONS
        )
          throw new Error(
            "Canonical convergence history exceeds or duplicates the active obligation ceiling.",
          );
        active.set(baseline.payload.obligationId, { baseline, latest: null, outcome: null });
      } else if (event.type === CONVERGENCE_STAGE_RECORDED) {
        const stage = event as NonNullable<KnowledgeConvergenceProjection["latest"]>;
        const row = active.get(stage.payload.obligationId);
        const predecessor = row?.latest ?? row?.baseline;
        if (
          row === undefined ||
          predecessor === undefined ||
          stage.projectId !== row.baseline.projectId ||
          stage.payload.predecessorEventId !== predecessor.eventId ||
          stage.payload.predecessorEventHash !== predecessor.eventHash
        )
          throw new Error("The convergence stage does not bind its canonical predecessor.");
        active.set(stage.payload.obligationId, { ...row, latest: stage });
      } else if (event.type === CONVERGENCE_OUTCOME_RECORDED) {
        const outcome = event as NonNullable<KnowledgeConvergenceProjection["outcome"]>;
        const row = active.get(outcome.payload.obligationId);
        if (
          row === undefined ||
          outcome.projectId !== row.baseline.projectId ||
          outcome.payload.originalEventId !== row.baseline.eventId ||
          outcome.payload.originalEventHash !== row.baseline.eventHash
        )
          throw new Error("The convergence outcome does not bind its canonical baseline.");
        if (outcome.payload.terminalState === "current") lastCurrent = { ...row, outcome };
        active.delete(outcome.payload.obligationId);
      }
    }
  }
  if (active.size > MAXIMUM_CONVERGENCE_OBLIGATIONS)
    throw new Error("Canonical convergence history exceeds the active obligation ceiling.");
  return {
    rows: [...(lastCurrent === null ? [] : [lastCurrent]), ...active.values()],
    state: { active, lastCurrent, anchor },
  };
}

/**
 * One cycle-scoped replay per canonical event head. Appends change the head, so every later read
 * after a durable effect replays again; an unchanged head returns the same projection.
 */
export function memoizedKnowledgeConvergenceReplay(
  events: OutboxStore,
): () => KnowledgeConvergenceProjection[] {
  let cached: { head: string | null; rows: KnowledgeConvergenceProjection[] } | null = null;
  return () => {
    const head = events.latest()?.eventHash ?? null;
    if (cached === null || cached.head !== head)
      cached = { head, rows: replayKnowledgeConvergence(events) };
    return cached.rows;
  };
}

/** Capacity can delay an obligation, but its canonical source is always replayable. */
export function reconcileKnowledgeConvergenceOutbox(
  events: OutboxStore,
  rows: readonly KnowledgeConvergenceProjection[],
  now: string,
): number {
  let recovered = 0;
  for (const row of rows) {
    if (row.outcome !== null) continue;
    const event = row.latest ?? row.baseline;
    if (row.latest !== null && row.latest.payload.state !== "queued") continue;
    if (events.getOutbox(event.eventId, KNOWLEDGE_CONVERGENCE_DESTINATION) !== null) continue;
    const inserted = events.transact(
      (transaction) =>
        transaction.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION) <
          MAXIMUM_CONVERGENCE_OBLIGATIONS &&
        transaction.enqueue({
          eventId: event.eventId,
          destinationId: KNOWLEDGE_CONVERGENCE_DESTINATION,
          enqueuedAt: now,
        }).inserted,
    );
    if (inserted) recovered++;
    else break;
  }
  return recovered;
}
