# ADR-1133: Check a suspected break in the turn it stands in

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0738](../turn-judgment/0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (what the check reads, on which tier, and how its answer is decided), [ADR-0924](../turn-judgment/0924-show-how-often-a-confirmed-violation-is-wrong-beside-its-count.md) (the sample shown), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Amended by: [ADR-1138](../../../coordination/work-records/promises/1138-give-the-turn-judgment-a-bounded-list-of-open-records.md) (the judgment reads a bounded list of records, so its input changes)
Related: [the measurement](../../../../evidence/quality/owner-rule-turn-check-in-turn.md), [ADR-1131](../../../coordination/work-records/promises/1131-let-the-check-of-a-promise-name-the-record-that-covers-it.md), pli_40b121c107f6a934f32ad9ec

## Context

One call judges a turn against the rules in force and names suspected breaks. A second call checks each of them and decides whether the turn is held or the break sent back. The installed check reads the rule and the one named message, action, or record, on the provider's fast tier, and answers yes or no.

On 201 suspected breaks that an agent read without seeing any answer, the installed check was wrong both ways: it confirmed 62 of the 138 that broke nothing, and passed 39.5 of the 61 that did (means of two answers).

Two causes were found by asking again about the same words:

- **It cannot see what keeps the rule, or what was left undone.** Most suspected breaks are of a duty: to follow something up, to say how it was checked, to ask first. What keeps such a duty, or shows it was dropped, stands elsewhere in the turn or in a work record.
- **It says only yes or no.** Given the turn as well, a strong model still confirmed without saying which clause was broken or that it had looked for what keeps it.

## Decision

- **The check reads the item in its turn.** Beside the rule and the item with the quoted part, it is given what the turn was asked (its prompt, at most 6,000 characters), the agent's messages, its tool calls as the judgment reads them, and open work records with their done-when: the 40 of the session's conversation that changed last, and every other one that the turn's words name by ID, whoever holds it.
- **It copies its grounds.** It answers with the rule's clause (`clause`), the words of the item that break it or null (`breaks`), the words or the record that keep the rule or null (`kept`), and one sentence (`why`).
- **Code decides.** A break is confirmed when `breaks` holds words and `kept` is null. An answer outside the contract, blank grounds among them, leaves the check unfinished, as before.
- **It is asked on the provider's strong tier.** The judgment stays on the fast tier.
- **A stretch that is not a whole ended turn keeps the old check.** That is the line check of a running turn, the words written after a hold, a turn too long to be read whole, and a provider without a transcript reading. What such a stretch leaves out would read as left undone.
- **No rule is told apart.** No list, ID, or pattern chooses the check.
- **The judgment does not change.** Its text, its input, and its tier are as they were.

`packages/repository-knowledge/src/owner-rule-turn-check.ts` owns the question and its answer, `packages/repository-knowledge/src/owner-rule-turn-check-work.ts` the records any check is shown, and `packages/repository-knowledge/src/owner-rule-turn-reading.ts` the lines every call reads a rule and a turn by. `packages/repository-knowledge-runtime/src/owner-rule-turn-judge.ts` picks the check, `packages/repository-knowledge-runtime/src/owner-rule-turn-evidence.ts` reads the prompt, and `packages/adapter-claude/src/transcript-turn-messages.ts` says which words of a line are one.

## Rejected alternatives

- **A stronger model on the item alone.** On an earlier sample it confirmed fewer wrong breaks and missed more real ones.
- **The turn, without copied grounds.** On a sample its text was not written on, it confirmed as many wrong breaks as the installed check, 34.0 of 182.
- **The new question on the fast or the balanced tier.** The fast one confirmed 97 of 353 wrongly and the balanced one 42, where the strong one confirmed 33. The balanced one also caught 35 of 48 real ones instead of 39.
- **Showing records closed in the turn.** With open records only, the check caught 26.0 instead of 25.0 of 36 real breaks and confirmed 20.5 instead of 25.0 of 107 wrongly.
- **A list of the cases judged wrongly.** Each new case would need another entry.
- **Asking first whether a clause is due.** On the sample it was written on, it confirmed 23 instead of 32 of 58 wrong breaks. On breaks confirmed later it let one wrong one go and missed as many real ones as it newly found ([asked on new breaks](../../../../evidence/quality/owner-rule-turn-check-in-turn.md#asking-first-whether-a-clause-is-due)).

## Evidence

[The measurement](../../../../evidence/quality/owner-rule-turn-check-in-turn.md) asked this code's own requests about the 201 cases, twice each. The bar was fixed before any answer: a third fewer wrong confirmations with the 95% interval below zero, no more real breaks missed with the interval of the missed share ending at 10 points or less, and at least 20 real ones.

| Check                       | Real breaks caught, of 61 | Wrong confirmations, of 138 |
| --------------------------- | ------------------------- | --------------------------- |
| Installed, item alone       | 21.5                      | 62.0                        |
| In its turn, copied grounds | 43.0                      | 34.0                        |

Wrong confirmations fell by 28.0 (95% interval 5.5 to 61.0), and the missed share fell by 35.2 points (16.2 to 50.0).

## Side effects

- **A check costs more.** It reads and writes about 18,000 tokens instead of 3,200, and takes 6.6 seconds at the median and 10.5 at the 95th percentile instead of 4.8 and 7.1. At 4 dollars a million tokens read, 0.2 read from the cache, and 20 written, that is about 0.06 dollars.
- **A day costs about 4% more judgment tokens.** Two projects made 14,819 judgment calls on 2026-12-29, about 214 million tokens. 1,244 of them judged a turn's end, and a turn brought 0.42 suspected breaks in the sample, so about 520 checks change: 7.7 million tokens and 29 dollars more a day. Their agents' own calls cost about 4,160 dollars in the day before 2026-12-29T18:49Z.
- **More real breaks hold a turn.** The check confirms about as many as before, 77 instead of 83.5 of the sample, and more of them are real.

## Limits

- **Four of nine confirmations are still wrong,** 34.0 of 77.0 that could be told, where 62.0 of 83.5 were.
- **For some rules it is wrong more often.** On `f7df1e7e` it confirmed 7.0 wrongly instead of 4.5 of 15, and caught 5.5 instead of 1.0 of 6.
- **One reader, once.** Long cases were read in extracts, and no second reading measured the agreement.
- **An agent's own instructions were not in the sample.** The new check decides their breaks too. On 2026-12-29 they were 113 of 514 suspected breaks, 22%, promises left out. An installed day measured them apart (see Verification).
- **Checks outside a whole ended turn are unchanged and unmeasured here.** Of 2,443 checks on 2026-12-29, 969 were of a running turn's lines, 647 of a commit's words, and 25 of words written after a hold.
- **A prompt can hide a hold.** When a new prompt comes after a hold and before the agent writes again, the words after it get the new check. That order was made in a test and occurred in none of 445 real stretches after a hold.
- **The check is not told what the bound of 40 records left out.** A record of the conversation that is older than those and not named can keep a duty the check calls broken. Records were left out in 161 of the 196 read cases that were given a turn. The check was not wrong more often there: on 24.0 of 109 that broke nothing, against 6.5 of 25 where all were shown.
- **What the judgment never suspects stays missed.** Of 40 cases that neither check confirmed, 7 were real. A strong model judging the first 60 turns suspected 5 breaks, 2 of which the fast one had not, and the new check confirmed neither.
- **A model the owner chose for background work wins in the resident,** and the strong tier of Codex is not measured.

## Verification

- **Tests.** The request, which records reach it, and what each answer comes to (`packages/repository-knowledge/test/owner-rule-turn-check.test.ts`). Which check a stretch gets, and where the prompt is read (`packages/repository-knowledge-runtime/test/owner-rule-turn-check.test.ts`). A `Stop` that ends a turn whose other message keeps the rule (`apps/cli/test/turn-judgment-stop.test.ts`).
- **After install.** On the day from 2026-12-30T14:41Z, other agents than the author read the 194 confirmed breaks whose text was still there. Of owner rules 55 of 145 were wrong (38%), of an agent's own instructions 3 of 43 (7%). Four rules made 44 of the 55. The strong tier answered between 678 and 910 such checks for 46 to 108 dollars, where 520 and 29 had been foreseen ([an installed day](../../../../evidence/quality/owner-rule-turn-check-in-turn.md#an-installed-day)).
