// ADR-0700: how records stand to each other and who stands above a worker, read from the records.
// It decides nothing.
import {
  OPEN_RECORDS,
  PARENT_LINK,
  REVIEWS_LINK,
  WORKER_CONVERSATION_LINK,
} from "./work-ledger-kept.js";
import {
  OWNER,
  partyKey,
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";

/** Whether the work waits no longer: it ended, or its result waits for its requester. */
export function workEnded(record: WorkRecord | undefined): boolean {
  return record === undefined || record.state !== "open" || record.result !== null;
}

/**
 * The open records, in the ledger's order, read from the kept index: a list costs the open work,
 * never every record made (ADR-0826).
 */
export function openRecords(ledger: WorkLedger): WorkRecord[] {
  return ledger.records.indexed(OPEN_RECORDS).map(([, record]) => record);
}

/** The records assigned while this one was worked on. */
export function childrenOf(ledger: WorkLedger, itemId: string): WorkRecord[] {
  return ledger.records.linked(PARENT_LINK, itemId).map(([, record]) => record);
}

/** The reviews of the records, in the ledger's order. */
export function reviewsOf(ledger: WorkLedger, ...itemIds: string[]): WorkRecord[] {
  return ledger.records.linked(REVIEWS_LINK, ...itemIds).map(([, record]) => record);
}

/** The records whose worker works in the conversation, in the ledger's order. */
export function workedIn(ledger: WorkLedger, workspaceId: string): WorkRecord[] {
  return ledger.records.linked(WORKER_CONVERSATION_LINK, workspaceId).map(([, record]) => record);
}

/** The work under the record, the reviews of that work, and what must end before the record. */
export function linkedTo(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  const first = record.after
    .map((itemId) => ledger.records.get(itemId))
    .filter((item): item is WorkRecord => item !== undefined);
  const under = childrenOf(ledger, record.itemId);
  const reviewed = new Set(
    under.filter(({ state }) => state === "open").map((item) => item.itemId),
  );
  const reviews = reviewsOf(ledger, ...reviewed);
  // One record read twice may be two values: a kept fold parses a row at each read.
  const byId = new Map([...under, ...reviews, ...first].map((item) => [item.itemId, item]));
  return [...byId.values()];
}

/** What the record still waits for. */
export function waitingFor(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  return linkedTo(ledger, record).filter((item) => !workEnded(item));
}

/**
 * Whether the record still waits for something its worker does not hold. What the worker holds
 * itself moves only when the worker does, so a result from somebody else does not wait for it.
 */
export function waitsForOthers(ledger: WorkLedger, record: WorkRecord): boolean {
  return waitingFor(ledger, record).some((item) => !sameParty(item.with, record.worker));
}

/** The record and those above it, nearest first; a broken or circular chain ends. */
export function withAncestors(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  const chain: WorkRecord[] = [];
  const seen = new Set<string>();
  for (let next: WorkRecord | undefined = record; next !== undefined;) {
    if (seen.has(next.itemId)) break;
    seen.add(next.itemId);
    chain.push(next);
    next = next.parentId === null ? undefined : ledger.records.get(next.parentId);
  }
  return chain;
}

/** Whether the party's conversation was removed or its agent retired. */
export function partyGone(ledger: WorkLedger, party: WorkParty): boolean {
  return ledger.holds.get(partyKey(party))?.reason === "gone";
}

export function inParties(parties: readonly WorkParty[], party: WorkParty): boolean {
  return parties.some((item) => sameParty(item, party));
}

/**
 * Who stands above the worker of a record and is still here, nearest first, the owner last. It
 * answers who may act on the record, so it walks past closed records; where the record goes next
 * is `partiesWaitingAbove`.
 */
export function partiesAbove(ledger: WorkLedger, record: WorkRecord): WorkParty[] {
  return requestersOf(ledger, record, withAncestors(ledger, record));
}

/**
 * Who above the worker still waits for the record, nearest first, the owner last. The walk stops
 * at a closed record: its requester took its result and waits for nothing under it, so work moved
 * up past it would be with nobody (pli_3ca9b3ba).
 */
export function partiesWaitingAbove(ledger: WorkLedger, record: WorkRecord): WorkParty[] {
  const chain = withAncestors(ledger, record);
  // Every caller moves an open record, so the first closed one in the chain is above it.
  const closed = chain.findIndex((item) => item.state !== "open");
  return requestersOf(ledger, record, closed < 0 ? chain : chain.slice(0, closed));
}

/**
 * The next party above `from` that still waits for the record; the owner above everyone. Every
 * move that sends a record up, or asks above, goes here, so none passes a closed record.
 */
export function oneStepUp(ledger: WorkLedger, record: WorkRecord, from: WorkParty): WorkParty {
  const above = partiesWaitingAbove(ledger, record);
  return above[above.findIndex((party) => sameParty(party, from)) + 1] ?? OWNER;
}

function requestersOf(ledger: WorkLedger, record: WorkRecord, chain: WorkRecord[]): WorkParty[] {
  const above: WorkParty[] = [];
  for (const item of chain) {
    if (sameParty(item.requester, record.worker) || partyGone(ledger, item.requester)) continue;
    if (!inParties(above, item.requester)) above.push(item.requester);
  }
  return inParties(above, OWNER) ? above : [...above, OWNER];
}

/** Everyone who asked for what is above work under `record`, and every worker above it. */
function askedAbove(ledger: WorkLedger, record: WorkRecord): WorkParty[] {
  return withAncestors(ledger, record).flatMap((item, depth) =>
    depth === 0 ? [item.requester] : [item.requester, item.worker],
  );
}

/**
 * Whether work under `record` given or handed to `to` goes above the caller (`work_upward`).
 * Another agent is above in any of its conversations; the caller's own agent only in the very
 * conversation above, so a conversation the caller opens for a step of its own record is not
 * (pli_3ca9b3ba).
 */
export function receiverAbove(
  ledger: WorkLedger,
  record: WorkRecord,
  input: { readonly by: WorkAgent; readonly to: WorkAgent },
): boolean {
  const same = sameAgent(input.by, input.to) ? sameParty : sameAgent;
  return askedAbove(ledger, record).some((party) => same(party, input.to));
}
