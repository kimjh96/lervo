import { newestAndNamed, newestFirst, workForCheck } from "./owner-rule-turn-check-work.js";
import type { OwnerRuleTurnEvidence } from "./owner-rule-turn-judgment-contract.js";

// Which of an agent's open records are read for the promises of its last message: by the judgment
// that names a promise, by the search before its check, and by the check (ADR-1138).

/** The older records changed last that are searched for a promise's record. */
export const TURN_PROMISE_OLDER_RECORDS = 160;
/** Other agents' records changed last that are searched before a promise is confirmed (ADR-1198). */
export const TURN_PROMISE_OTHERS_RECORDS = 160;
/** How many of those, the newest, the second reading is shown whatever the search names. */
export const TURN_PROMISE_OTHERS_SHOWN = 10;

type OpenWork = OwnerRuleTurnEvidence["openWork"];

const isOwn = ({ others }: OpenWork[number]) => others !== true;

/**
 * The records a check of `lastMessage` reads: the agent's own changed last, and every record the
 * message names, whoever holds it. Whether one covers the promise stays the check's to read.
 */
export function turnPromiseCheckWork(lastMessage: string, openWork: OpenWork): OpenWork {
  return workForCheck(lastMessage, openWork, isOwn);
}

/**
 * The newest of the agent's own records that `turnPromiseCheckWork` leaves out. They are searched for
 * a promise's record before its check (ADR-1138). A record older than these is read when the message
 * names it, so the search too stays the same size however many records are open.
 */
export function turnPromiseOlderWork(lastMessage: string, openWork: OpenWork): OpenWork {
  const read = new Set(turnPromiseCheckWork(lastMessage, openWork));
  return newestFirst(openWork.filter((record) => isOwn(record) && !read.has(record))).slice(
    0,
    TURN_PROMISE_OLDER_RECORDS,
  );
}

/**
 * The newest records of other agents that the message does not name, so no check has read them. A
 * promise that none of the agent's own covers is read once more beside some of these (ADR-1198).
 */
export function turnPromiseOthersWork(lastMessage: string, openWork: OpenWork): OpenWork {
  const read = new Set(turnPromiseCheckWork(lastMessage, openWork));
  return newestFirst(openWork.filter((record) => !isOwn(record) && !read.has(record))).slice(
    0,
    TURN_PROMISE_OTHERS_RECORDS,
  );
}

/**
 * The records a judgment of a turn reads: those of the turn's own conversation, bounded as a check
 * bounds them and in the order given. A promise whose record is left out is named here and settled
 * by its check, which looks through `turnPromiseOlderWork` too.
 */
export function turnJudgmentWork(messages: readonly string[], openWork: OpenWork): OpenWork {
  const here = openWork.filter(({ elsewhere }) => elsewhere !== true);
  const read = new Set(newestAndNamed(messages.at(-1) ?? "", here));
  return here.filter((record) => read.has(record));
}
