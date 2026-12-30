// What became of the record a session's turn is for while the turn ran, in the words that tell its
// agent (ADR-0700). Read from one copy of the ledger; it keeps nothing.
import {
  answeredBy,
  finishedByOwnSession,
  hasPart,
  sameAgent,
  sameParty,
  takenFrom,
  type WorkAgent,
  type WorkHandedFrom,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { actor, became, who, type AnswerWords } from "./terminal-work-elsewhere.js";
import { answerText } from "./work-answer-words.js";
import { workLine } from "./work-command-text.js";

/** A change somebody else made to the record a session's turn is for, not told yet. */
export interface ChangedWork {
  readonly itemId: string;
  readonly revision: number;
  readonly text: string;
}

/**
 * Who has a record in which the turn's conversation has no part any more; null when the
 * conversation gave it away itself. It is read from the change that took it, never from the last
 * one: the new worker may have changed the record since (pli_5e788ca3).
 */
function leftTo(record: WorkRecord, taken: WorkHandedFrom | null, agent: WorkAgent): string | null {
  if (taken !== null && sameParty(taken.by, agent)) return null;
  const { worker, requester } = record;
  if (taken?.role === "worker")
    return sameAgent(worker, agent)
      ? `${actor(taken.by, taken.forOwner)} handed it to ${holder(worker, agent)}; leave it to that one.`
      : became.handed(taken.by, taken.forOwner, worker);
  const has =
    taken?.role === "requester"
      ? `its result is for ${holder(requester, agent)} now`
      : `it is with ${holder(record.with, agent)} now`;
  return `${has}; nothing more is asked of you here.`;
}

/** Who has it now, as this conversation's agent reads it: its own other conversation by its ID. */
const holder = (party: WorkParty, agent: WorkAgent): string =>
  party.kind === "agent" && sameAgent(party, agent)
    ? `your conversation ${party.workspaceId}`
    : who(party);

/** What became of a record the turn's conversation has a part in; null when nothing left it. */
function whatBecame(
  ledger: WorkLedger,
  itemId: string,
  agent: WorkAgent,
  words: AnswerWords,
): string | null {
  const record = ledger.records.get(itemId)!;
  const by = ledger.causedBy.get(itemId) ?? { kind: "owner" };
  const forOwner = ledger.forOwner.has(itemId);
  // pli_9659098b: the agent's other session gave the result, not somebody else.
  if (finishedByOwnSession(record, by, agent)) return became.finished(by);
  if (record.state === "cancelled") return became.dropped(by, forOwner);
  if (record.state === "aside") return became.aside(by, forOwner);
  if (record.state === "done")
    return `${actor(by, forOwner)} closed it; nothing more is asked of it.`;
  if (record.stopped !== null) return became.stopped();
  if (!sameParty(record.with, agent)) return `it is with ${who(record.with)} now.`;
  const answerer = answeredBy(ledger, record);
  if (answerer !== null) return answerText(became.answered(answerer), words.get(itemId) ?? null);
  return null;
}

/** The change to tell the session's agent, read from one copy of the ledger. */
export function workChangeOf(
  ledger: WorkLedger,
  sessionDigest: string,
  agent: WorkAgent,
  words: AnswerWords = new Map(),
): ChangedWork | null {
  const call = ledger.sessions.get(sessionDigest);
  const record = call === undefined ? undefined : ledger.records.get(call.itemId);
  if (record === undefined || record.revision <= call!.revision) return null;
  const by = ledger.causedBy.get(record.itemId);
  if (by !== undefined && sameParty(by, agent)) return null;
  // What took the record from the conversation is said once, by its own revision, and what others
  // do to the record after it is not this conversation's to hear.
  const left = !hasPart(record, agent);
  const taken = left ? takenFrom(ledger, record, agent) : null;
  const what = left
    ? leftTo(record, taken, agent)
    : whatBecame(ledger, record.itemId, agent, words);
  return what === null
    ? null
    : {
        itemId: record.itemId,
        revision: taken?.revision ?? record.revision,
        text: `Lervo work changed while you work on it:\n${workLine(record, what)}`,
      };
}
