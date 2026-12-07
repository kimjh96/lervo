import {
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "./work-record.js";
import { waitingFor } from "./work-record-links.js";
import { openReviews } from "./work-record-shown.js";
import { holdInForce, pendingWorkCalls } from "./work-record-calls.js";
import { recordWait, type OnMain } from "./work-record-wait-of.js";
import { MAXIMUM_HANDED_WAIT_HOURS } from "./work-record-waits.js";

/**
 * ADR-0700: the owner's list. It has what waits for the owner, and the work of agents that does not
 * start, with why. Reading it changes nothing.
 */
export type OwnerWorkReason =
  /** With the owner: it asks something, the owner stopped it, or it did not move below. */
  | "question"
  | "stopped"
  | "result"
  | "stuck"
  /** With an agent: the call was missed for good, a limit has no reset time, or nobody starts it. */
  | "not_started"
  | "limited"
  | "waiting"
  /**
   * Its `approval` or `landing` wait has not changed for a day (ADR-0737); `code` names the wait.
   * Its holder must open a review, or the default branch has not held its approved commit.
   */
  | "waiting_too_long"
  /** Its conversation is closed, so its agent takes it up nowhere. */
  | "conversation_closed";

export interface OwnerWork {
  readonly record: WorkRecord;
  readonly reason: OwnerWorkReason;
  /** Why the call was not delivered, for `not_started`; the wait, for `waiting_too_long`. */
  readonly code: string | null;
  /** When the record last changed. */
  readonly since: string;
}

/** A call whose agent is free starts within seconds; after this, nobody is there to start it. */
const NOBODY_STARTS_MS = 10 * 60_000;

/** How long an `approval` or `landing` wait may stand unchanged before the owner sees it. */
export const WAITING_TOO_LONG_MS = MAXIMUM_HANDED_WAIT_HOURS * 3_600_000;

function withOwner(record: WorkRecord): OwnerWorkReason {
  if (record.stopped !== null) return "stopped";
  if (record.question) return "question";
  return record.result === null ? "stuck" : "result";
}

/** Whether a turn given to the agent has not ended: its end would have changed the record. */
function inTurn(ledger: WorkLedger, agent: WorkAgent): boolean {
  return [...ledger.records.values()].some((record) => {
    if (record.state !== "open" || !sameParty(record.with, agent)) return false;
    const called = ledger.called.get(record.itemId) ?? 0;
    if (called === 0) return false;
    if (record.result !== null)
      return called >= record.revision && openReviews(ledger, record.itemId).length === 0;
    if (called < record.callRevision) return false;
    return !sameParty(record.worker, agent) || waitingFor(ledger, record).length === 0;
  });
}

/**
 * What waits for the owner. `closed` names the conversations that are closed: work left open in
 * one, as old records moved into it after it closed, has nobody to take it up. `onMain` is the
 * commits of open results Git says the default branch holds; without it, no record has the
 * `landing` wait, so none is listed for it.
 */
export function ownersWork(
  ledger: WorkLedger,
  now: string,
  closed: ReadonlySet<string> = new Set(),
  onMain: OnMain = null,
): OwnerWork[] {
  const pending = new Set(pendingWorkCalls(ledger, now).map(({ itemId }) => itemId));
  const listed: OwnerWork[] = [];
  for (const record of ledger.records.values()) {
    if (record.state !== "open") continue;
    const since = ledger.changedAt.get(record.itemId) ?? record.createdAt;
    const add = (reason: OwnerWorkReason, code: string | null = null) =>
      listed.push({ record, reason, code, since });
    if (record.with.kind === "owner") {
      add(withOwner(record));
      continue;
    }
    // Lervo holds what its own check takes or sends back; nothing of it waits for the owner.
    if (record.with.kind === "lervo") continue;
    if (closed.has(record.with.workspaceId)) {
      add("conversation_closed");
      continue;
    }
    const missed = ledger.undelivered.get(record.itemId);
    const hold = ledger.holds.get(partyKey(record.with));
    if (missed?.final === true && missed.revision === record.revision)
      add("not_started", missed.code);
    else if (hold?.reason === "stopped") add("stopped");
    else if (hold?.reason === "limited" && hold.until === null) add("limited");
    else if (
      !holdInForce(hold, now) &&
      pending.has(record.itemId) &&
      Date.parse(now) - Date.parse(since) >= NOBODY_STARTS_MS &&
      !inTurn(ledger, record.with)
    )
      add("waiting");
    else if (Date.parse(now) - Date.parse(since) >= WAITING_TOO_LONG_MS) {
      const wait = recordWait(ledger, record, onMain);
      if (wait === "approval" || wait === "landing") add("waiting_too_long", wait);
    }
  }
  return listed.sort(
    (left, right) =>
      left.since.localeCompare(right.since) ||
      left.record.itemId.localeCompare(right.record.itemId),
  );
}
