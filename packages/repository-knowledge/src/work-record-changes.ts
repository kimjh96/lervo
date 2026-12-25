// ADR-0826: which records changed after a place in the store's order or after a time, read from
// the kept links of `changedOrder` and `changedAt`. A read costs the records changed since, never
// every record made. It decides nothing.
import { CHANGED_AT_LINK, CHANGED_ORDER_LINK, orderTarget } from "./work-ledger-kept.js";
import type { WorkLedger } from "./work-record.js";

/** The records whose last change comes after the change at `after`, with its place, in order. */
export function changedAfter(
  ledger: Pick<WorkLedger, "changedOrder">,
  after: number,
): [string, number][] {
  return ledger.changedOrder.linkedFrom(CHANGED_ORDER_LINK, orderTarget(after + 1));
}

/**
 * The records whose last change comes after `since`, with its time. Both are ISO times, which
 * the ledger compares as strings.
 */
export function changedSince(
  ledger: Pick<WorkLedger, "changedAt">,
  since: string,
): [string, string][] {
  return ledger.changedAt.linkedFrom(CHANGED_AT_LINK, since).filter(([, at]) => at > since);
}
