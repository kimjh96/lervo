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

/** How far a session has read the records: the newest change, and the records written then. */
export interface WorkSeen {
  readonly at: string;
  /** `<itemId>@<revision>` of the changes written at `at`, which a later read must not repeat. */
  readonly keys: readonly string[];
}

export type WorkElsewhereChange = "dropped" | "aside" | "stopped" | "waits";

export interface WorkElsewhere {
  readonly record: WorkRecord;
  readonly change: WorkElsewhereChange;
  readonly by: WorkParty;
}

const keyOf = (record: WorkRecord): string => `${record.itemId}@${record.revision}`;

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

/** How far these records go: the newest change, and every change written at that time. */
export function workSeenOf(ledger: WorkLedger): WorkSeen | null {
  let at: string | null = null;
  for (const time of ledger.changedAt.values()) if (at === null || time > at) at = time;
  if (at === null) return null;
  const keys = [...ledger.changedAt]
    .filter(([, time]) => time === at)
    .map(([itemId]) => keyOf(ledger.records.get(itemId)!));
  return { at, keys };
}

/**
 * The changes somebody else made to the agent's records since `seen`, oldest first. The record a
 * session's turn is for is told by its own line, and is left out.
 */
export function workChangedElsewhere(
  ledger: WorkLedger,
  input: {
    readonly agent: WorkAgent;
    readonly turnItemId: string | null;
    readonly seen: WorkSeen;
  },
): WorkElsewhere[] {
  const { agent, seen } = input;
  const told = new Set(seen.keys);
  const changed: (WorkElsewhere & { readonly at: string })[] = [];
  for (const [itemId, at] of ledger.changedAt) {
    if (at < seen.at || itemId === input.turnItemId) continue;
    const record = ledger.records.get(itemId)!;
    if (at === seen.at && told.has(keyOf(record))) continue;
    const by = ledger.causedBy.get(itemId);
    if (by === undefined || sameParty(by, agent)) continue;
    const change = changeOf(record, agent);
    if (change !== null) changed.push({ record, change, by, at });
  }
  return changed
    .toSorted((left, right) => left.at.localeCompare(right.at))
    .map(({ record, change, by }) => ({ record, change, by }));
}
