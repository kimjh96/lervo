import { inOneOrder } from "@lervo/name-order-contract";

import type { OwnerRuleTurnEvidence } from "./owner-rule-turn-judgment-contract.js";

// Which of an agent's open records a judgment of a turn or a check of it reads. An agent can hold
// hundreds, so what is read stays the same size however many are open (ADR-1131, ADR-1138).

type OpenWork = OwnerRuleTurnEvidence["openWork"];

/** The most recently changed records that are read, beside those the words name. */
export const TURN_CHECK_RECORDS = 40;
/** The longest reason a check gives, and the longest kept with the break it confirmed. */
export const TURN_CHECK_WHY_CHARACTERS = 300;
/** How much of a record's ID, from its start, words give at least when they name the record. */
const NAMED_ID_CHARACTERS = 12;

const namedIn =
  (words: string) =>
  ({ itemId }: OpenWork[number]) =>
    words.includes(itemId.slice(0, NAMED_ID_CHARACTERS));

/** The record changed last comes first. */
export function newestFirst(records: OpenWork): OpenWork {
  return records.toSorted((a, b) => inOneOrder(b.changedAt ?? "", a.changedAt ?? ""));
}

/** Of `records`, those changed last, newest first, then the older ones that `words` name. */
export function newestAndNamed(words: string, records: OpenWork): OpenWork {
  const isNamed = namedIn(words);
  return newestFirst(records).filter((record, at) => at < TURN_CHECK_RECORDS || isNamed(record));
}

/**
 * The open records a check of `words` reads (ADR-1131): of those that are `ours`, the ones changed
 * last, newest first, and every record the words name, whoever holds it. An agent often tells what
 * another agent's record already plans. An ID only chooses what is shown; what the record keeps
 * stays the check's to read.
 */
export function workForCheck(
  words: string,
  openWork: OpenWork,
  ours: (record: OpenWork[number]) => boolean,
): OpenWork {
  return [
    ...openWork.filter((record) => !ours(record)).filter(namedIn(words)),
    ...newestAndNamed(words, openWork.filter(ours)),
  ];
}

/** A record as a check is shown it, without the marks that only choose it. */
export function shownWorkRecord({
  elsewhere: _elsewhere,
  others: _others,
  changedAt: _changedAt,
  ...record
}: OpenWork[number]) {
  return record;
}
