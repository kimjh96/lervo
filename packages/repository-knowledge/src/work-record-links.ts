// ADR-0700: how records stand to each other and who stands above a worker, read from the records.
// It decides nothing.
import {
  OWNER,
  partyKey,
  sameParty,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";

/** Whether the work waits no longer: it ended, or its result waits for its requester. */
export function workEnded(record: WorkRecord | undefined): boolean {
  return record === undefined || record.state !== "open" || record.result !== null;
}

/** The records assigned while this one was worked on. */
export function childrenOf(ledger: WorkLedger, itemId: string): WorkRecord[] {
  return [...ledger.records.values()].filter((item) => item.parentId === itemId);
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
  const reviews = [...ledger.records.values()].filter(
    (item) => item.reviews !== null && reviewed.has(item.reviews),
  );
  return [...new Set([...under, ...reviews, ...first])];
}

/** What the record still waits for. */
export function waitingFor(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  return linkedTo(ledger, record).filter((item) => !workEnded(item));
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

/** Who stands above the worker of a record and is still here, nearest first, the owner last. */
export function partiesAbove(ledger: WorkLedger, record: WorkRecord): WorkParty[] {
  const above: WorkParty[] = [];
  for (const item of withAncestors(ledger, record)) {
    if (sameParty(item.requester, record.worker) || partyGone(ledger, item.requester)) continue;
    if (!inParties(above, item.requester)) above.push(item.requester);
  }
  return inParties(above, OWNER) ? above : [...above, OWNER];
}
