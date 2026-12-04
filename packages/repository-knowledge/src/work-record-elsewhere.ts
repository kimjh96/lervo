import {
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";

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

export type WorkElsewhereChange = "dropped" | "aside" | "stopped" | "waits";

export interface WorkElsewhere {
  readonly record: WorkRecord;
  readonly change: WorkElsewhereChange;
  readonly by: WorkParty;
}

/** What became of the agent's record, or null when the session need not be told. */
function changeOf(record: WorkRecord, agent: WorkAgent): WorkElsewhereChange | null {
  if (sameAgent(record.worker, agent)) {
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

/** Whether the record's last change comes after where the session reads from. */
function isNew(ledger: WorkLedger, itemId: string, from: WorkReadFrom): boolean {
  if ("after" in from) return (ledger.changedOrder.get(itemId) ?? 0) > from.after;
  return (ledger.changedAt.get(itemId) ?? "") > from.since;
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
  for (const [itemId, order] of ledger.changedOrder) {
    if (itemId === input.turnItemId || !isNew(ledger, itemId, from)) continue;
    const record = ledger.records.get(itemId)!;
    const by = ledger.causedBy.get(itemId);
    if (by === undefined || sameParty(by, agent)) continue;
    const change = changeOf(record, agent);
    if (change !== null) changed.push({ record, change, by, order });
  }
  return changed
    .toSorted((left, right) => left.order - right.order)
    .map(({ record, change, by }) => ({ record, change, by }));
}
