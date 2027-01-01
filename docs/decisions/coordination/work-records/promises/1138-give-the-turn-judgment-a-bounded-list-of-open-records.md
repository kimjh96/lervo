# ADR-1138: Give the turn judgment a bounded list of open records

Status: `accepted`
Decision date: 2026-12-30
Amended by: [ADR-1198](1198-read-other-agents-records-before-a-promise-is-confirmed.md) (a promise the check would confirm has other agents' newest records searched too, and is read a second time)
Amends: [ADR-0738](../../../knowledge/store/turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("Open work" is a bounded list, no longer all of it), [ADR-0747](../0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md) (which open records the judgment reads), [ADR-1118](1118-ask-a-promise-again-when-its-agent-has-opened-a-record-since.md) (the judgment reads one conversation's records, no longer all of them), [ADR-1131](1131-let-the-check-of-a-promise-name-the-record-that-covers-it.md) ("The judgment does not change", and the check reads the older records a search names), [ADR-1133](../../../knowledge/store/delivery-evidence/1133-check-a-suspected-break-in-the-turn-it-stands-in.md) (the judgment's input does change: it reads the bounded list), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Related: [the measurement](../../../../evidence/quality/turn-promise-check-record.md), pli_27bfc5124afe0fb95e1cfdd7

## Context

Every `Stop` of an agent asks a fast model whether the turn kept its rules and whether each promise of its last message has an open work record (ADR-0738, ADR-0747). The judgment was given every open record of the conversation, each with its title and up to 300 characters of its done-when.

An agent that leads a conversation gathers hundreds of them. In `axli` on 2026-12-29 one session's judgments read 106,761 tokens at the median and never fewer than 89,215, where the median of the project was 54,734. That session alone read 28.8 of the project's 44.4 million tokens of first judgments that day. Over the replayed turns the input grew by 159 tokens for each open record.

Cause: the judgment's input holds the whole list, so it grows with the records and not with the turn.

## Decision

- **The judgment reads a bounded list.** Of the open records of the turn's conversation: the 40 that changed last, and every older one the last message names by its ID. A conversation with 40 or fewer is judged on the same request as before.
- **One place owns which records are read.** `packages/repository-knowledge/src/owner-rule-turn-check-work.ts` holds the bound of 40 and how the newest and the named are chosen, for the check of a rule's break (ADR-1133) too. `packages/repository-knowledge/src/turn-promise-work.ts` makes the three choices for a promise from it: the judgment's, the check's, and the older records that are searched. `packages/repository-knowledge/src/owner-rule-turn-judgment-contract.ts` applies the judgment's when it builds the request, so the `Stop`, the `Stop` after a hold, and the resident all ask with it.
- **The older records are searched before a promise is checked.** The check reads the agent's 40 records changed last over every conversation (ADR-1131), so a record the judgment left out is always left out of the check too. When an agent has more, the fast model first reads the message, the quoted promise, and the 160 of its other open records that changed last, and names at most 10 that could be for the work (`packages/repository-knowledge/src/turn-promise-older-work.ts`). The strong check then reads those beside its 40 and alone decides, as before. `packages/repository-knowledge-runtime/src/owner-rule-turn-judge.ts` orders the two calls.
- **Every one of the three lists has a fixed size.** 40, 40, and 160 records, beside those the message names. A record older than all of them is read when the message names it, so an agent held for such a promise names its record and the promise is asked again (ADR-1118).
- **A search that does not finish leaves the promise unchecked.** So does an answer that names only records it was not given. The turn is then judged again like any other with an unfinished check, and no promise is confirmed.
- **The question is unchanged.** The judge's text does not say that older records were left out. That is how it was measured.

## Rejected alternatives

- **No records at all: name every promise, and match them to records in a call of its own.** The first call read 12,400 tokens, and it named the real promises at least as often: 0.91 of the time on 15 turns against 0.78. It also named 2.6 promises a turn instead of 0.9, so nearly every turn would need the second call, with its own list of records, and more turns the strong check. That is one more stage, and its cost in all was not measured.
- **The 40 newest of every conversation.** ADR-1131 measured that and rejected it: with it the judgment and the check together caught 11.3 of 18 real promises, where the conversation's full list caught 13.2.
- **Cutting each record shorter.** The input would still grow with the records.
- **Leaving the check as it was.** The judgment used to see an older record and stay silent, which hid the check's own bound. Nari put 21 promises that only the bounded judgment named to the check: 4 were called uncovered though an older record covers them.
- **Searching every older record.** The search then read 36,000 tokens on average and up to 142,000, more with each open record. Of 58 records that a check named for a promise, 56 were among the agent's 200 changed last. The other two were in turns where a nearer record covered the same promise.
- **Choosing the older records by shared words.** The record that covers a promise ranked from 20th to 219th of its list in five cases, because the message is often Korean and the record English.
- **Searching only after a check found no record.** It gave the same verdicts. 49 of 89 promises needed the search anyway, and then a second strong check, so it cost more and took longer.
- **Showing the search the titles alone.** It found the covering record for 25 of 30 promises, and for 29 of 30 with the done-when.

## Evidence

[The measurement](../../../../evidence/quality/turn-promise-check-record.md#a-bounded-list-for-the-judgment) asked the judgment again about 150 real turns whose conversation had more than 40 open records, 790 answers in all, none failed. Averages for one turn, and the 95% range of the difference:

| For one turn                                   | Every record | Bounded | Difference                 |
| ---------------------------------------------- | ------------ | ------- | -------------------------- |
| Input tokens                                   | 57,481       | 21,290  | -36,190 (-40,935..-31,328) |
| Input tokens for each further open record      | 159          | -6      |                            |
| Dollars of the judgment                        | 0.0144       | 0.0070  | -0.007 (-0.008..-0.006)    |
| Promises named                                 | 0.511        | 0.544   | +0.03 (-0.03..+0.09)       |
| Breaks of other rules that the check confirmed | 0.111        | 0.127   | +0.016 (-0.019..+0.051)    |
| Breaks of other rules named before the check   | 0.337        | 0.288   | -0.05 (-0.11..+0.02)       |

Of 13 promises that readers had found to have no record, and that still have none with every record read, the judgment named 10.0 again with every record and 10.3 with the bounded list.

What the promise check makes of them, over 147 of these turns and all 118 promises that either list named:

| For one turn                              | Before | After  | Difference              |
| ----------------------------------------- | ------ | ------ | ----------------------- |
| Promises confirmed to have no record      | 0.350  | 0.270  | -0.081 (-0.148..-0.018) |
| The same, of those the new check confirms | 0.289  | 0.270  | -0.019                  |
| Dollars, judgment and promise check       | 0.0537 | 0.0497 | -0.004 (-0.009..+0.001) |
| Dollars on the 68 turns drawn at random   | 0.0204 | 0.0142 | -0.006 (-0.011..-0.001) |
| Tokens of the judgment and the search     | 57,535 | 31,340 | -26,194                 |
| The same on the 68 turns drawn at random  | 64,290 | 22,753 | -41,537                 |

- **Fewer promises are sent back in error.** The old check called 73 of the 118 uncovered. The new one clears 21 of these. It confirms 6 of the 45 the old one cleared. Nari asked the 4 of those for which the old check had named a record again, five times each: 9 of 20 answers of the new check and 6 of 20 of the old one confirmed the promise. Four promises cannot rule out a small loss.
- **The four promises Nari found, and the real ones.** Over two runs, the 4 with an older record were cleared 10 of 10 times (one was named twice), and the 11 others without a record were confirmed 22 of 22 times. Every check finished. This bar was written before the answers.
- **The bound of the search.** The 47 promises of agents with more than 200 open records were asked again with it: 43 got the same verdict, 2 turned to confirmed, and 2 to cleared. The bar allowed one turned to confirmed, so it was missed. Asked four times more, one of the two was cleared every time by the same record and the other twice, so the check's own wavering explains both.

## Side effects

- **A promise the judgment names costs one more call.** The search read 20,000 tokens on average, about 0.005 dollars. It runs 0.09 times a turn on the random turns.
- **The check of a promise takes longer.** With the search the median is 15.5 seconds and the 90th percentile 22.5, against a median of 5.4 and a 95th percentile of 8.2 without. A `Stop` that runs out of time leaves the check to the resident, as before.

## Limits

- **One measure was set before the answers and missed.** The bar said that breaks named before the check must not fall. On 68 turns drawn at random they fell from 0.24 to 0.16 a turn (-0.157..-0.005). Every named break was then put to the product's own check: 2.3 and 1.8 were confirmed over the 68 turns, and 16.6 and 19.0 over all 150. The bounded list names fewer breaks that the check would drop. Counting confirmed ones was chosen after the named ones were seen.
- **The search can miss.** Given every older record, it found the covering one in 29 of 30 cases. One other promise was confirmed twice although a check with every record had once named a record for it. A record that changed before the agent's 200 newest and that the message does not name is not seen. The bound of 160 was chosen on the 58 named records above.
- **Prices of the strong check.** One reading costs 0.078 dollars on average, and 0.076 to 0.088 with the candidates. The provider's cache made repeated readings cheaper, so the table uses those averages. The dollars of a turn held in error are not counted.
- **Breaks were confirmed by the check before ADR-1133.** The counts of confirmed breaks above come from it. How the bounded list and the new check work together was not measured.
- **Few real promises.** 13 turns, where the plan asked for 20. A loss of up to an eighth of them, or a sixth of the confirmed breaks, would lie inside the ranges.
- **Not measured.** An installed day, a turn judged again after a hold, and Codex.

## Verification

- **Tests.** Which records the judgment reads, and that its request and the search keep one size with ten times the records (`packages/repository-knowledge/test/turn-promise-work.test.ts`). The search, its broken answers, and the order and lists of the two calls (`packages/repository-knowledge/test/turn-promise-older-work.test.ts`, `packages/repository-knowledge-runtime/test/turn-promise-check-steps.test.ts`).
- **After install (`pli_50aae28f`).** On one installed day, for `lervo` and `axli`: tokens of first judgments for each session beside its open records, the promises and rule breaks confirmed for each 100 judged turns, and the dollars of the judgment and the check together, before and after. Every confirmed promise of the day is read, and those that an older open record covers are counted, as are the promise checks a `Stop` left unfinished.
- **When to take it back.** In conversations with more than 40 open records, each 100 judged turns had 8.6 confirmed breaks of owner rules in `lervo` from 2026-12-25 to 29 (4.8 to 14.4 a day) and 13.7 in `axli` (8.2 to 20.9). If a project falls below its lowest of those on two installed days in a row, the bound goes unless another cause is shown.
- **Telling it from ADR-1133.** That decision changes what counts as confirmed in every conversation and may be installed on the same day. This one changes no request of a conversation with 40 records or fewer, where `lervo` had 11.9. So a fall in both groups is not this bound's. `axli` had only 171 of its 1,862 turns in the smaller group, too few to tell. A fall there is settled by judging 68 of that day's turns again with both lists and putting every suspected break to the new check. It also goes, or the search is changed, when more than one in ten confirmed promises had an open record. The first bar is coarse: a fall in `axli` from about 13 to 9 would not reach it, so the day's count is reported beside all five days, not only against the lowest.
