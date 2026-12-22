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
 * What a second move with nothing new, a send-back or a hand-over by one who made one before, does.
 * Below the owner it goes one step up (rule 2), which stops two agents moving work back and forth.
 * Nothing is above the owner, so there the owner's delegate moves it on for the owner, and anyone
 * else, whose earlier moves already sent it up, is refused, never answered as a move that changed
 * nothing (Bora, pli_99a0979b). Without that refusal, a requester sent work up, then down again
 * at once, and round, while the owner never touched it.
 */
export function repeatedMove(
  record: WorkRecord,
  delegate: boolean | undefined,
): "up" | "on" | "refused" {
  if (record.with.kind !== "owner") return "up";
  return delegateHolds(record, delegate) ? "on" : "refused";
}

/**
 * Whether the owner holds an open record it did not stop, so its delegate has work to act on. It
 * reads the open records, never every record made (ADR-0826): each prompt asks it.
 */
export function ownerHoldsWork(ledger: WorkLedger): boolean {
  return openRecords(ledger).some((record) => delegateHolds(record, true));
}
