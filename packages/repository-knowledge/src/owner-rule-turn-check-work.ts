import type { OwnerRuleTurnEvidence } from "./owner-rule-turn-judgment-contract.js";

type OpenWork = OwnerRuleTurnEvidence["openWork"];

/** The most recently changed records a check reads, beside those the words name. */
export const TURN_CHECK_RECORDS = 40;
/** How much of a record's ID, from its start, words give at least when they name the record. */
const NAMED_ID_CHARACTERS = 12;

/**
 * The open records a check of `words` reads (ADR-1131): of those that are `ours`, the ones changed
 * last, newest first, and every record the words name, whoever holds it. An agent can hold hundreds,
 * and it often tells what another agent's record already plans. An ID only chooses what is shown;
 * what the record keeps stays the check's to read.
 */
export function workForCheck(
  words: string,
  openWork: OpenWork,
  ours: (record: OpenWork[number]) => boolean,
): OpenWork {
  const isNamed = ({ itemId }: OpenWork[number]) =>
    words.includes(itemId.slice(0, NAMED_ID_CHARACTERS));
  const own = openWork
    .filter(ours)
    .toSorted((a, b) => (b.changedAt ?? "").localeCompare(a.changedAt ?? ""));
  return [
    ...openWork.filter((record) => !ours(record) && isNamed(record)),
    ...own.filter((record, at) => at < TURN_CHECK_RECORDS || isNamed(record)),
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
