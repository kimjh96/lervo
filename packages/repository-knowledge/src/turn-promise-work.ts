import type { OwnerRuleTurnEvidence } from "./owner-rule-turn-judgment-contract.js";

// Which of an agent's open records are read for the promises of its last message. An agent can hold
// hundreds, so neither the judgment nor the check of a promise is given them all: what they read
// stays the same size however many records are open (ADR-1131, ADR-1138).

/** The agent's records changed last that are read, beside those the message names. */
export const TURN_PROMISE_RECORDS = 40;
/** The older records changed last that are searched for a promise's record. */
export const TURN_PROMISE_OLDER_RECORDS = 160;
/** How much of a record's ID, from its start, a message gives at least when it names the record. */
const NAMED_ID_CHARACTERS = 12;

type OpenWork = OwnerRuleTurnEvidence["openWork"];

const namedIn =
  (lastMessage: string) =>
  ({ itemId }: OpenWork[number]) =>
    lastMessage.includes(itemId.slice(0, NAMED_ID_CHARACTERS));

/** Changed last first. */
const newestFirst = (records: OpenWork): OpenWork =>
  records.toSorted((a, b) => (b.changedAt ?? "").localeCompare(a.changedAt ?? ""));

/** `records` changed last, newest first, then the older ones `lastMessage` names. */
function newestAndNamed(lastMessage: string, records: OpenWork): OpenWork {
  const isNamed = namedIn(lastMessage);
  return newestFirst(records).filter((record, at) => at < TURN_PROMISE_RECORDS || isNamed(record));
}

/**
 * The records a check of `lastMessage` reads: the agent's own changed last, newest first, and every
 * record the message names, whoever holds it. An agent often tells what another agent's record
 * already plans. An ID only chooses what is shown; whether the record covers the promise stays the
 * check's to read.
 */
export function turnPromiseCheckWork(lastMessage: string, openWork: OpenWork): OpenWork {
  return [
    ...openWork.filter((record) => record.others === true).filter(namedIn(lastMessage)),
    ...newestAndNamed(
      lastMessage,
      openWork.filter(({ others }) => others !== true),
    ),
  ];
}

/**
 * The newest of the agent's own records that `turnPromiseCheckWork` leaves out. They are searched for
 * a promise's record before its check (ADR-1138). A record older than these is read when the message
 * names it, so the search too stays the same size however many records are open.
 */
export function turnPromiseOlderWork(lastMessage: string, openWork: OpenWork): OpenWork {
  const read = new Set(turnPromiseCheckWork(lastMessage, openWork));
  return newestFirst(
    openWork.filter((record) => record.others !== true && !read.has(record)),
  ).slice(0, TURN_PROMISE_OLDER_RECORDS);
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
