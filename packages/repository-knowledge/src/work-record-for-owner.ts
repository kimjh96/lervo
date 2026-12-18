import { openRecords } from "./work-record-links.js";
import type { WorkLedger, WorkRecord } from "./work-record.js";

/**
 * ADR-0765: whether the owner's delegate may act for the owner on a record: the owner holds it and
 * did not stop it. Rule 2 sends a record up past every agent above it, and a record the owner
 * asked for has no agent above it, so without a delegate nobody could take, send back, or drop it.
 * The delegate is the agent the owner hired to own the product; the CLI reads it from the
 * project's agents (`ownerDelegate`), as the records never name it. A record the owner stopped
 * stays the owner's: only the owner's own words start it again.
 */
export function delegateHolds(record: WorkRecord, delegate: boolean | undefined): boolean {
  return delegate === true && record.with.kind === "owner" && record.stopped === null;
}

/**
 * Whether the owner holds an open record it did not stop, so its delegate has work to act on. It
 * reads the open records, never every record made (ADR-0826): each prompt asks it.
 */
export function ownerHoldsWork(ledger: WorkLedger): boolean {
  return openRecords(ledger).some((record) => delegateHolds(record, true));
}
