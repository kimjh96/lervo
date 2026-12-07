import {
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "./work-record.js";

/**
 * pli_293d7c2c: a question for the owner belongs to the agent that asked it, not to one of its
 * sessions. While the owner has not answered, that agent acts on the record from any of its
 * sessions as the session that asked, so a question that became moot never stays in the owner's
 * list. Only `done`, `return`, and `drop` read it; nothing else changes who acts.
 */

/** The record waits for the owner's answer to a question, not for the owner's word after a stop. */
export function waitsForOwnerAnswer(record: WorkRecord): boolean {
  return (
    record.with.kind === "owner" &&
    record.question &&
    record.stopped === null &&
    record.result === null
  );
}

/**
 * The session `by` acts as on `record`: while the record waits for the owner's answer, the session
 * of its agent that asked, which is the worker or an agent above that was asked and passed the
 * question on. Otherwise, and for any other agent, `by` itself.
 */
export function askingSession(record: WorkRecord, by: WorkAgent): WorkAgent {
  if (!waitsForOwnerAnswer(record)) return by;
  const askers = [record.worker, ...record.askedOf].filter(
    (party): party is WorkAgent => party.kind === "agent",
  );
  return (
    askers.find((party) => sameParty(party, by)) ??
    askers.find((party) => sameAgent(party, by)) ??
    by
  );
}

/**
 * pli_7e2254ad: a question record is its asker's alone, whoever its requester became. Removing the
 * conversation that asked gives the record's requester to the lead or the owner and leaves the
 * removed session its worker, yet the question is still the agent's: `as` from
 * {@link askingSession} may drop it, or withdraw it while its worker is gone.
 */
export function asksOwnQuestion(ledger: WorkLedger, record: WorkRecord, as: WorkAgent): boolean {
  return (
    ledger.questions.has(record.itemId) &&
    waitsForOwnerAnswer(record) &&
    sameParty(record.worker, as)
  );
}

/**
 * pli_77e9d35f: the result of an agent's own work belongs to the agent, not to one of its
 * sessions. An agent often finishes in another conversation than the one its record is with, as a
 * reviewer that reads the result there; there, its `done` on its own open work, with a verdict or
 * without, is taken as given by the session the work is with. That holds for a review made with
 * `--reviews` and for a plain record (Orin on pli_7855eeb5). Another agent's session is not.
 */
export function finishingSession(record: WorkRecord, by: WorkAgent): WorkAgent {
  if (record.with.kind !== "agent") return by;
  return sameParty(record.with, record.worker) && sameAgent(record.with, by) ? record.with : by;
}
