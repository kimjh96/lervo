import {
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";
import { changedAfter, changedSince } from "./work-record-changes.js";
import { answeredBy } from "./work-record-questions.js";

/**
 * pli_98646d07: a change to an agent's record reaches every session of that agent, wherever it
 * works now, not only the conversation the record names. This reads which changes a session has
 * not been told; it decides nothing and reads no text.
 */

/**
 * Where a session reads from: after the change at a place in the store's order, which it has read
 * up to; or, before its first read, after the time its session was launched.
 */
export type WorkReadFrom = { readonly after: number } | { readonly since: string };

/** `answered`: another agent answered a question the agent asked (pli_d1c21572). */
export type WorkElsewhereChange =
  "dropped" | "aside" | "stopped" | "waits" | "finished" | "answered";

export interface WorkElsewhere {
  readonly record: WorkRecord;
  readonly change: WorkElsewhereChange;
  readonly by: WorkParty;
  /** `by` made the change for the owner (ADR-0765, the ledger's `forOwner`). */
  readonly forOwner: boolean;
}

/**
 * pli_9659098b: another session of the same agent gave the result of work this session holds, as
 * it may since pli_77e9d35f. The holding session would otherwise go on with work that is done.
 */
export function finishedByOwnSession(record: WorkRecord, by: WorkParty, agent: WorkAgent): boolean {
  return (
    by.kind === "agent" &&
    sameAgent(by, agent) &&
    !sameParty(by, agent) &&
    sameParty(record.worker, agent) &&
    record.result !== null
  );
}

/** What became of the agent's record, or null when the session need not be told. */
function changeOf(
  ledger: WorkLedger,
  record: WorkRecord,
  by: WorkParty,
  agent: WorkAgent,
): WorkElsewhereChange | null {
  if (finishedByOwnSession(record, by, agent)) return "finished";
  if (sameAgent(record.worker, agent)) {
    if (answeredBy(ledger, record) !== null) return "answered";
    if (record.state === "cancelled") return "dropped";
    if (record.state === "aside") return "aside";
    if (record.state === "open" && record.stopped !== null && sameAgent(record.stopped, agent))
      return "stopped";
  }
  // What calls the agent in its own conversation comes there as a call after the turn.
  const elsewhere =
    record.with.kind === "agent" &&
    sameAgent(record.with, agent) &&
    record.with.workspaceId !== agent.workspaceId;
  const calls = record.callRevision === record.revision || record.result !== null;
  return record.state === "open" && record.stopped === null && elsewhere && calls ? "waits" : null;
}

/**
 * The records whose last change comes after where the session reads from, with its place: read from
 * the kept links, so it costs the changes since, never every record (ADR-0826).
 */
function changedFrom(ledger: WorkLedger, from: WorkReadFrom): [string, number][] {
  if ("after" in from) return changedAfter(ledger, from.after);
  return changedSince(ledger, from.since).map(([itemId]) => [
    itemId,
    ledger.changedOrder.get(itemId) ?? 0,
  ]);
}

/**
 * The changes somebody else made to the agent's records after `from`, in the store's order. The
 * record a session's turn is for is told by its own line, and is left out.
 */
export function workChangedElsewhere(
  ledger: WorkLedger,
  input: {
    readonly agent: WorkAgent;
    readonly turnItemId: string | null;
    readonly from: WorkReadFrom;
  },
): WorkElsewhere[] {
  const { agent, from } = input;
  const changed: (WorkElsewhere & { readonly order: number })[] = [];
  for (const [itemId, order] of changedFrom(ledger, from)) {
    if (itemId === input.turnItemId) continue;
    const record = ledger.records.get(itemId)!;
    const by = ledger.causedBy.get(itemId);
    if (by === undefined || sameParty(by, agent)) continue;
    const change = changeOf(ledger, record, by, agent);
    const forOwner = ledger.forOwner.has(itemId);
    if (change !== null) changed.push({ record, change, by, forOwner, order });
  }
  return changed
    .toSorted((left, right) => left.order - right.order)
    .map(({ order: _order, ...item }) => item);
}
