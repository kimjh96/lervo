import {
  hasPart,
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkHandedFrom,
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

/**
 * `answered`: another agent answered a question the agent asked (pli_d1c21572). `handed`: the
 * agent's work on it went to another agent (pli_5e788ca3).
 */
export type WorkElsewhereChange =
  "dropped" | "aside" | "stopped" | "waits" | "finished" | "answered" | "handed";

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

/**
 * The hand-over by somebody else that took the record from the agent, which does not have it back;
 * null for none. It is read from the hand-over itself, never from the last change, since the new
 * worker may have changed the record before the session reads (pli_5e788ca3).
 */
export function handedAway(
  ledger: WorkLedger,
  record: WorkRecord,
  agent: WorkAgent,
): WorkHandedFrom | null {
  if (sameAgent(record.worker, agent)) return null;
  const handed = ledger.handedFrom
    .get(record.itemId)
    ?.findLast(({ role, party }) => role === "worker" && sameAgent(party, agent));
  return handed === undefined || sameParty(handed.by, agent) ? null : handed;
}

/**
 * The last change that took the record from this one conversation, whatever it was to it and also
 * when the same agent has it elsewhere now; null while the conversation still has a part in it.
 */
export function takenFrom(
  ledger: WorkLedger,
  record: WorkRecord,
  party: WorkAgent,
): WorkHandedFrom | null {
  if (hasPart(record, party)) return null;
  const taken = ledger.handedFrom.get(record.itemId);
  return taken?.findLast((from) => sameParty(from.party, party)) ?? null;
}

const comesAfter = ({ order, at }: WorkHandedFrom, from: WorkReadFrom): boolean =>
  "after" in from ? order > from.after : at > from.since;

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
    const change =
      by === undefined || sameParty(by, agent) ? null : changeOf(ledger, record, by, agent);
    if (change !== null) {
      const forOwner = ledger.forOwner.has(itemId);
      changed.push({ record, change, by: by!, forOwner, order });
      continue;
    }
    const handed = handedAway(ledger, record, agent);
    if (handed !== null && comesAfter(handed, from))
      changed.push({
        record,
        change: "handed",
        by: handed.by,
        forOwner: handed.forOwner,
        order: handed.order,
      });
  }
  return changed
    .toSorted((left, right) => left.order - right.order)
    .map(({ order: _order, ...item }) => item);
}
