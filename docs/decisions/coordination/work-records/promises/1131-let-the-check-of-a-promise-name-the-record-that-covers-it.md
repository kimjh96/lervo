# ADR-1131: Let the check of a promise name the record that covers it

Status: `accepted`
Decision date: 2026-12-30
Amended by: [ADR-1138](1138-give-the-turn-judgment-a-bounded-list-of-open-records.md) (the judgment reads a bounded list too, and the check reads the older records a search names), [ADR-1198](1198-read-other-agents-records-before-a-promise-is-confirmed.md) (a promise the check would confirm is read once more beside other agents' records the message does not name, and the check's reason is kept)
Amends: [ADR-0747](../0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md) (what the check is asked and how its answer is decided), [ADR-1118](1118-ask-a-promise-again-when-its-agent-has-opened-a-record-since.md) (which records the check reads), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Related: [the measurement](../../../../evidence/quality/turn-promise-check-record.md), [ADR-0924](../../../knowledge/store/turn-judgment/0924-show-how-often-a-confirmed-violation-is-wrong-beside-its-count.md), pli_011806c05d91e36d6b3ab38f

## Context

A promise in a turn's last message that no open work record covers holds the turn or denies the agent's next tool call (ADR-0747, ADR-0854). A second call checks each promise the judgment names. On 2026-12-29 Nari read 38 promises the installed check had confirmed in one project: 7 were real, 30 were not, and 1 could not be told.

Two causes were found by asking the check again about the same words:

- **The check says only yes or no.** It is given up to hundreds of records and answers `violation` without saying where it looked. Nothing shows whether it missed the record.
- **The covering record is not in the list.** An agent often tells what another agent's record already plans, and names that record. The check read only the records the agent holds or gave out.

## Decision

- **The check names the record.** It answers whether the quote promises work (`promise`), which open record is for that work (`record`, an ID or null), and why in one sentence (`why`).
- **Code decides.** A promise is confirmed as uncovered when `promise` is true and `record` is none of the records the check was given. An answer outside the contract leaves the check unfinished, as before.
- **It is asked on the provider's strong tier.** The turn's judgment stays on the fast tier. A call names the tier it was measured on (`tier`), so the `Stop`, the resident, and the check of a promise asked again all ask it there. A provider that names no strong model answers on the caller's. The record of judgment calls holds the model each call ran on.
- **It reads fewer of the agent's records.** The 40 of the agent's records that changed last, in any conversation, and every older one the message names.
- **It reads a record the message names, whoever holds it.** The records of other agents are read from the same ledger and marked `others`. Only one the message names by its ID reaches the check. The judgment is never given them.
- **An ID only chooses what is shown.** Whether a record covers the promise stays the check's to read. This keeps ADR-1118's reason for not matching IDs: no pattern decides what words mean.
- **The judgment does not change.** Its text, its records, and its tier are as they were.

The question and its answer are owned by `packages/repository-knowledge/src/turn-promise-check.ts`, and the records by `packages/repository-knowledge-runtime/src/turn-promise-open-work.ts`. `packages/repository-knowledge-runtime/src/owner-rule-turn-judge.ts` names the tier of a call, and `apps/cli/src/turn-judgment-ask.ts` picks the model for it. The callers that hand it the strong model are `apps/cli/src/turn-judgment-stop.ts`, `apps/cli/src/turn-judgment-after-hold.ts`, `apps/cli/src/rule-line-check.ts`, and `apps/cli/src/promise-asked-again.ts`.

## Rejected alternatives

- **The same question on a stronger model.** It confirmed fewer wrong promises, and it also missed real ones: 11 of 17 caught, where the installed check caught 14.
- **Naming the record on the fast or the balanced tier.** The fast one confirmed more wrong promises than the installed check, 86 against 79.5 of 116. The balanced one was wrong 65.5 times and caught 15 of 17.
- **Giving the judgment the shorter list too.** It halves the judgment's input, and with the new check it caught 11.3 of 18 real promises, where the full list caught 13.2.
- **Every open record of the project.** One project holds hundreds for one agent alone.

## Evidence

[The measurement](../../../../evidence/quality/turn-promise-check-record.md) asked each check about 214 promises of 2026-12-23 to 29 that agents other than the author of this change had read: 22 real and 192 not.

| Check                              | Real ones confirmed, of 22 | Wrong ones confirmed, of 192 |
| ---------------------------------- | -------------------------- | ---------------------------- |
| Installed, fast tier               | 17.0                       | 116.8                        |
| Names the record, strong tier      | 21.0                       | 68.5                         |
| The same, with named others (this) | 21.0                       | 46.5                         |

A call read 9,700 to 12,200 tokens on average instead of 28,600, and took 7 to 8 seconds at the 95th percentile instead of 12. It cost about 0.05 dollars instead of 0.003.

## Side effects

- **A day costs more money and fewer tokens.** On 2026-12-29 the first judgment named a promise in 222 of 1,246 kept turns of two projects. One check for each would read about 2.7 million tokens instead of 6.3 million, and cost about 12 dollars instead of 0.7. A turn asked again brings more than one.
- **A record of another agent can cover a promise.** The agent then has no record of its own that brings the work back to it. The words name who holds it.

## Limits

- **Two of three confirmations are still wrong.** In these samples 21 of 67.5 confirmations were real, where 17 of 133.8 were. The samples hold mostly what the installed check confirmed, so the share on an installed day is not known.
- **The last step has no fresh sample.** Reading named records of others was chosen after the answers for all four samples were seen. It was then asked again only where its list differs, 67 promises.
- **A covering record can still be left out.** One of the agent's own that is neither among the 40 changed last nor named, or one of another agent that the message does not name.
- **Most real cases are close.** Of the 22, many got their record seconds to minutes after the turn ended.
- **A model the owner chose for background work wins in the resident.** With a fast one, its checks are the arm that confirmed more wrong than the installed check, 86.0 where that had 79.5.
- **The strong tier of Codex is not measured.**

## Verification

- **Tests.** The request, which records reach it, and what each answer comes to (`packages/repository-knowledge/test/turn-promise-check.test.ts`). The `Stop` asks the check alone on the strong tier, and ends a turn whose promise another agent's named record covers (`apps/cli/test/turn-judgment-promise.test.ts`). The resident asks it there too (`packages/repository-knowledge-runtime/test/owner-rule-turn-rejudge-governed.test.ts`).
- **After install.** On one installed day: the promises confirmed, each read by hand by an agent other than the author of this change, with the number of checks, their models, tokens, dollars, and time.
