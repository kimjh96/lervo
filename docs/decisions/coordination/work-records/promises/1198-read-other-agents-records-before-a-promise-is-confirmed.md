# ADR-1198: Read other agents' records before a promise is confirmed

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1131](1131-let-the-check-of-a-promise-name-the-record-that-covers-it.md) (another agent's record is read although the message does not name it, and a confirmed promise is read twice), [ADR-1138](1138-give-the-turn-judgment-a-bounded-list-of-open-records.md) (the lists read for a promise, and the search), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Related: [the measurement](../../../../evidence/quality/turn-promise-check-record.md#other-agents-records), [ADR-0738](../../../knowledge/store/turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), pli_499cd2e40c2084a5be7f8770

## Context

A promise at the end of a turn is sent back when no open work record covers it (ADR-0747). A record covers it whoever holds it. The check, though, is shown another agent's record only when the message names it by its ID (ADR-1131). An agent that writes "the next step goes with the fix Haru is landing" without the ID is told that no record exists.

Nari read 22 promises that the installed check confirmed on 2026-12-31. 14 had an open record, 7 had none, and 1 could not be told. For 5 of the 14 the record belonged to another agent and was not in the check's list.

A confirmed violation also kept no reason. The record held the quote and a digest of the check's answer, so why a promise was called uncovered could not be read afterwards.

## Decision

- **A promise about to be confirmed is read once more.** The first reading stays as ADR-1131 and ADR-1138 have it. When it finds no record, the fast tier searches the 160 records of other agents that changed last, and names at most 10. The strong tier then reads the first list again, together with the 10 newest of those 160 and the ones the search named.
- **Only a new record clears it.** Code clears the promise when the second answer names a record that the first reading was not given. Any other answer leaves the first one standing: it read the same words and the same records differently, which is no new ground.
- **What does not finish confirms nothing.** A search or second reading that fails leaves the check unfinished, and the turn is judged again later.
- **The reason is kept.** Each confirmed violation holds the check's own sentence as `why`, at most 300 characters. This goes for the check of a rule in its turn (ADR-1133) too. The check of an item alone asks for no reason, so its violations have none.

`packages/repository-knowledge/src/turn-promise-work.ts` chooses the records, `packages/repository-knowledge/src/turn-promise-older-work.ts` owns both searches, and `packages/repository-knowledge/src/turn-promise-check.ts` decides what the second answer comes to. `packages/repository-knowledge-runtime/src/owner-rule-turn-judge.ts` orders the calls, and `packages/repository-knowledge-runtime/src/owner-rule-turn-judgment-entry.ts` owns the kept reason.

## Rejected alternatives

- **Only the 10 newest records of others, with no search.** On the 14 new promises with a record it cleared 1 more answer of 28. The covering records stood as far as 145th by their last change.
- **Searching before every check.** It cleared fewer of the new ones than a second reading did, 19 of 28 still confirmed against 16, and the search would run for every named promise instead of about one in five.
- **Showing the second reading only the new records.** It cleared about as many, and it also cleared a real break: one promise without a record was taken as covered by another agent's similar record in 4 of 5 answers.
- **Taking the second answer as it is.** It let 2 real breaks go. One answer said the words promise nothing, and one named a record the first reading had already read.
- **Matching pull request numbers.** 3 of the wrong confirmations concern a promise that names a pull request where the record does not. No work record has a field for one. On 2026-12-31 the title or done-when of 74 of 430 open records in `lervo` and 6 of 1,802 in `axli` held such a number, and those words are shown already. A number could be found for only 1 of the 3. Reopen this when a later count finds more wrong confirmations caused by a number.

## Evidence

[The measurement](../../../../evidence/quality/turn-promise-check-record.md#other-agents-records) ran this code on 55 promises that the installed check had confirmed, with the records open at that time. Agents other than the author of this change had read each. Real breaks were asked five times, the others twice. The first reading and the end result come from the same run.

| Promises                        | Answers | First reading confirms | After the second reading |
| ------------------------------- | ------- | ---------------------- | ------------------------ |
| New, with an open record (14)   | 28      | 24                     | 15                       |
| Older, with an open record (21) | 41      | 32                     | 21                       |
| New, without a record (7)       | 34      | 32                     | 32                       |
| Older, without a record (12)    | 60      | 57                     | 57                       |

In this sample no real break was cleared by another agent's record. In a harder, constructed one some were (see the limits). The bar was fixed before the work: fewer wrong confirmations on the new ones, and no more real breaks missed.

## Side effects

- **A confirmed promise takes longer.** The two added calls took 21 seconds at the median and 29 at the 95th percentile. A `Stop` whose answer is out has 90 seconds, and what does not fit is left to the resident.
- **It costs more.** The search read 33,000 tokens on average on the fast tier and the second reading 14,000 on the strong one. Both run only for a promise the first reading would confirm.
- **An agent can lean on another agent's record.** ADR-1131 already allowed that for a named one. Nothing then brings the work back to the agent who promised it.

## Limits

- **Most wrong confirmations remain.** In 9 of the 14 new cases the first reading already had the record and read it differently. This change does not reach those. The kept reason is what lets them be studied.
- **The rule was chosen on these answers.** That only a new record clears was decided after the first answers of this sample were seen. The real breaks were then asked five times each with this code, and no fresh sample has tested it.
- **A similar record can clear a real break.** Bora took the covering record away from the promises that had one and left the similar records in place. Of the 40 that the first reading then confirmed, the second cleared 6. In 3 another record did cover the promise. 2 were cleared wrongly in all five repeats, and 1 in one of five. In the two, the same agent had a similar record and the promise was worded loosely. Yuna accepted this as a known limit, because the real breaks caught in the sample above stayed at 32 of 34 and 57 of 60 answers.
- **Few real breaks.** 19, and 9 of the older 12 were marked as unsure by their reader.
- **A record older than the 160 newest is not seen** unless the message names it.
- **Not measured.** An installed day, and Codex.

## Verification

- **Tests.** Which records of others are read (`packages/repository-knowledge/test/turn-promise-work.test.ts`), what a second answer comes to (`packages/repository-knowledge/test/turn-promise-check.test.ts`), the order, lists, and failures of the calls (`packages/repository-knowledge-runtime/test/turn-promise-check-steps.test.ts`), and the kept reason (`packages/repository-knowledge-runtime/test/owner-rule-turn-check.test.ts`). A `Stop` ends a turn whose promise another agent's unnamed record covers, and holds one that only an unrelated record stands beside (`apps/cli/test/turn-judgment-promise.test.ts`).
- **After install.** On one installed day, every confirmed promise read by an agent other than the author of this change: the share with an open record beside the 14 of 21 above, and the number of checks left unfinished.
- **When to take it back.** If a promise with no record is cleared by another agent's record that does not cover it in more than one of ten cleared ones read by hand.
