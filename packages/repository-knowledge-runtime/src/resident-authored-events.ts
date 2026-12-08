import { latestEventHashExcluding, type EventStore } from "@lervo/storage-contract";

/**
 * ADR-0598: event types a knowledge resident appends only to record its own outcome. Each one
 * is committed together with the state that carries its follow-up, and that state is already in
 * the resident's fence, so the event itself never needs to wake the resident:
 *
 * - `repository.knowledge.stage.recorded`: the successor job is enqueued in the same commit, and
 *   the fence reads the knowledge outbox counts and earliest due time.
 * - `document.freshness.cycle.completed`: a summary; freshness work lives in the freshness state
 *   and hold files the fence reads.
 * - `knowledge.instruction_capture.cycle.completed`: a summary; captured work lives in the
 *   capture queue the fence lists.
 *
 * Types that carry an obligation, an ownership change, or work for another reader (for example
 * convergence records, owner changes, candidate exchange, and materialization) are not listed and
 * still wake the resident. The same events appended by any other process are ignored as well;
 * their follow-up reaches the resident through the same outbox and state.
 */
export const RESIDENT_AUTHORED_EVENT_TYPES: readonly string[] = Object.freeze([
  "repository.knowledge.stage.recorded",
  "document.freshness.cycle.completed",
  "knowledge.instruction_capture.cycle.completed",
]);

/**
 * ADR-0727: event types that give a full cycle no work, whoever appends them. A team writes them
 * for its own record at every prompt, tool call, mention, and lease change, and the resident writes
 * its own skill assessments. A full cycle reads them only for a projection, prompt input, an
 * idempotency check, or retention roots, or their work reaches it through a queue the fence reads:
 *
 * - context, execution, document load, and resource usage records: read by no stage that makes work;
 * - terminal turn, context, session, and skill records: a turn's work is queued in the terminal skill
 *   and owner-turn capture queues, and practice usage is read once a day through `practiceDue`;
 * - mentions, agent and workstream snapshots, application workspaces, and plan items: projections and
 *   prompt input only;
 * - assignment records: read inside a claimed convergence stage, whose work is the knowledge outbox,
 *   and as retention roots, which the retention-only slice of ADR-0660 rechecks on its own due time;
 * - work-record facts other than a record's change: calls, deliveries, holds, waits, backing, and
 *   next steps never change a record's state, which is the only thing an owner's waiting messages
 *   (ADR-0702) wait for. `plan.work.changed` is handled below.
 *
 * A type not listed here still wakes the resident, so a new type can only wake it more often.
 */
export const UNWORKED_EVENT_TYPES: readonly string[] = Object.freeze([
  "context.selected",
  "context.quality.prepared",
  "execution.stages.observed",
  "document.loaded",
  "resource.usage.recorded",
  "terminal.context.prepared",
  "terminal.context.base_delivered",
  "terminal.turn.observed",
  "terminal.turn.cached_base_observed",
  "terminal.session.launch_prepared",
  "terminal.session.launched",
  "terminal.session.ended",
  "terminal.skill.observed",
  "terminal.skill.turn_assessed",
  "room.mention.recorded",
  "room.mention.delivered",
  "agent.context.promoted",
  "agent.identity.changed",
  "workstream.snapshot.recorded",
  "application.workspace.started",
  "plan.item.captured",
  "plan.item.updated",
  "plan.item.closed",
  "assignment.created",
  "assignment.claimed",
  "assignment.completed",
  "assignment.reopened",
  "assignment.lease.renewed",
  "assignment.lease.widened",
  "assignment.lease.narrowed",
  "assignment.convergence.archived",
  "assignment.claim.refused",
  "plan.work.called",
  "plan.work.undelivered",
  "plan.work.held",
  "plan.work.unbacked",
  "plan.work.backed",
  "plan.work.next",
  "plan.work.waiting",
  "plan.work.shown",
  "plan.work.pushed",
]);

/** The one work-record event that changes a record's state or joins a message to it (ADR-0702). */
export const WORK_RECORD_CHANGE_EVENT_TYPE = "plan.work.changed";

/**
 * The head hash of events a resident must react to. ADR-0727: a record's change gives a full cycle
 * work only while an owner's messages wait for their open record (ADR-0702), so it counts only then.
 */
export function foreignEventsHead(
  events: Pick<EventStore, "latest" | "latestHash" | "latestHashExcluding">,
  options: { exchangeWaiting?: boolean } = {},
): string | null {
  return latestEventHashExcluding(events, [
    ...RESIDENT_AUTHORED_EVENT_TYPES,
    ...UNWORKED_EVENT_TYPES,
    ...(options.exchangeWaiting === true ? [] : [WORK_RECORD_CHANGE_EVENT_TYPE]),
  ]);
}
