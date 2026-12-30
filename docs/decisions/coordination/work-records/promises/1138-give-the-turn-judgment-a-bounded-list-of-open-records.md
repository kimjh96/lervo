# ADR-1138: Give the turn judgment a bounded list of open records

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0738](../../../knowledge/store/turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) ("Open work" is a bounded list, no longer all of it), [ADR-0747](../0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md) (which open records the judgment reads), [ADR-1118](1118-ask-a-promise-again-when-its-agent-has-opened-a-record-since.md) (the judgment reads one conversation's records, no longer all of them), [ADR-1131](1131-let-the-check-of-a-promise-name-the-record-that-covers-it.md) ("The judgment does not change"), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Related: [the measurement](../../../../evidence/quality/turn-promise-check-record.md), pli_27bfc5124afe0fb95e1cfdd7

## Context

Every `Stop` of an agent asks a fast model whether the turn kept its rules and whether each promise of its last message has an open work record (ADR-0738, ADR-0747). The judgment was given every open record of the conversation, each with its title and up to 300 characters of its done-when.

An agent that leads a conversation gathers hundreds of them. In `axli` on 2026-12-29 one session's judgments read 106,761 tokens at the median and never fewer than 89,215, where the median of the project was 54,734. That session alone read 28.8 of the project's 44.4 million tokens of first judgments that day. Over the replayed turns the input grew by 159 tokens for each open record.

Cause: the judgment's input holds the whole list, so it grows with the records and not with the turn.

## Decision

- **The judgment reads a bounded list.** Of the open records of the turn's conversation: the 40 that changed last, and every older one the last message names by its ID. A conversation with 40 or fewer is judged on the same request as before.
- **One place owns which records are read for a promise.** `packages/repository-knowledge/src/turn-promise-work.ts` holds the bound and both choices, the judgment's and the check's. `packages/repository-knowledge/src/owner-rule-turn-judgment-contract.ts` applies the judgment's when it builds the request, so the `Stop`, the `Stop` after a hold, and the resident all ask with it.
- **The check is unchanged.** It reads the records of every conversation as ADR-1131 chose them. A promise whose record the judgment was not shown is only suspected, and its check can still find the record.
- **The question is unchanged.** The judge's text does not say that older records were left out. That is how it was measured.

## Rejected alternatives

- **No records at all: name every promise, and match them to records in a call of its own.** The first call read 12,400 tokens, and it named the real promises at least as often: 0.91 of the time on 15 turns against 0.78. It also named 2.6 promises a turn instead of 0.9, so nearly every turn would need the second call, with its own list of records, and more turns the strong check. That is one more stage, and its cost in all was not measured.
- **The 40 newest of every conversation.** ADR-1131 measured that and rejected it: with it the judgment and the check together caught 11.3 of 18 real promises, where the conversation's full list caught 13.2.
- **Cutting each record shorter.** The input would still grow with the records.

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

Of 14 promises that readers had found to have no record, the judgment named 10.0 again with every record and 10.6 with the bounded list. The check behind it is the same for both.

## Side effects

- **The check may run a little more often.** A covering record that is old and not named is not shown to the judgment. In the replays the number of promises named did not change.

## Limits

- **One measure was set before the answers and missed.** The bar said that breaks named before the check must not fall. On 68 turns drawn at random they fell from 0.24 to 0.16 a turn (-0.157..-0.005). Every named break was then put to the product's own check: 2.3 and 1.8 were confirmed over the 68 turns, and 16.6 and 19.0 over all 150. The bounded list names fewer breaks that the check would drop. Counting confirmed ones was chosen after the named ones were seen.
- **Few real promises.** 14 turns, where the plan asked for 20. A loss of up to an eighth of them, or a sixth of the confirmed breaks, would lie inside the ranges.
- **Not measured.** An installed day, a turn judged again after a hold, and Codex.

## Verification

- **Tests.** Which records the judgment reads, and that its request keeps one size with ten times the records (`packages/repository-knowledge/test/turn-promise-work.test.ts`). The neighbours of the judgment run unchanged.
- **After install.** On one installed day, for `lervo` and `axli`: tokens of first judgments for each session beside its open records, the promises and rule breaks confirmed for each 100 judged turns, and the dollars of the judgment and the check together, before and after.
- **When to take it back.** From 2026-12-25 to 29, each 100 judged turns had 9.3 to 12.9 confirmed breaks of owner rules in `lervo` and 8.2 to 20.9 in `axli`. If a project falls below its lowest of those on two installed days in a row, the bound goes unless another cause is shown.
