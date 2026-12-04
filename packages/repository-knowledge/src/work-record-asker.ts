import { sameAgent, sameParty, type WorkAgent, type WorkRecord } from "./work-record.js";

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
