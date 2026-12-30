// What became of the record a session's turn is for while the turn ran, in the words that tell its
// agent (ADR-0700). Read from one copy of the ledger; it keeps nothing.
import {
  answeredBy,
  finishedByOwnSession,
  handedAway,
  sameParty,
  type WorkAgent,
  type WorkLedger,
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

/** What became of the record, said to the agent whose turn is for it; null when nothing left it. */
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
  // A turn for a result is its requester's; only the worker's turn loses the work to another.
  if (!sameParty(record.worker, agent) && !sameParty(record.requester, agent)) {
    // The new worker may have changed it since; the hand-over is still by whoever made it.
    // One the agent made itself is nothing to tell, whatever the new worker did after it.
    const handed = handedAway(ledger, record, agent);
    return handed === null ? null : became.handed(handed.by, handed.forOwner, record.worker);
  }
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
  const what = whatBecame(ledger, record.itemId, agent, words);
  return what === null
    ? null
    : {
        itemId: record.itemId,
        revision: record.revision,
        text: `Lervo work changed while you work on it:\n${workLine(record, what)}`,
      };
}
