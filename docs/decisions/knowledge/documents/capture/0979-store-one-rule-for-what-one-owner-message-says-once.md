# ADR-0979: Store one rule for what one owner message says once

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0467](../0467-capture-owner-turns-semantically-in-the-knowledge-resident.md) (a statement its check agreed with can settle without a candidate when a rule from the same words states it), [ADR-0782](../../store/0782-supersede-a-held-owner-rule-the-conflict-check-finds-reversed.md) (the conflict check also judges a rule from the same words that states the new one)
Amends: [ADR-0755](../../maintenance/admission/0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md) (the cross-check is no longer the only call of a kept assessment)
Related: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0755](../../maintenance/admission/0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md), [ADR-0938](0938-correct-an-owner-rule-from-the-words-kept-beside-it.md) (the rule's private source, which names its messages), [ADR-0959](0959-keep-what-a-rule-check-compared-beside-the-rule.md) (the check kept beside the rule)

## Context

One owner message reaches Lervo by two routes. An agent submits the rule it states through intake, and the background reads the same message later. Each route writes the rule in its own words. The rule ID comes from those words, so the two texts get two IDs.

On 2026-12-25 one message in axli, "화면 테스트 한도 1분으로 해" ("make the screen test limit one minute"), became two rules 81 seconds apart. Both came into force with the same title and the same limit.

Cause: before a rule is stored, its check is given the rules the owner said after these words. A rule stored from the same message has the same time, so it was never shown.

The message alone cannot settle it. One real message rightly states 33 rules.

## Decision

1. **Compare with the rules from the same words.** Before either route stores a rule, Lervo finds the rules whose private source names one of the same messages. It keeps those that are in force or wait to be applied. One no-capability call (`owner_rule_same_words_check`) judges whether one of them already states all of the new rule. It shows at most 16 rules; more are judged in further calls. With no such rule, no call is made.
2. **What is missing comes before the verdict.** The answer names the nearest stored rule and lists every part of the new rule it does not require. A rule is already stated only when that list is empty. An answer that contradicts itself judged nothing.
3. **A stated rule is not stored again.** Intake returns `current`, or `stored` when the stating rule still waits, with `already_stated_from_same_words` and the ID of the stating rule. Background capture counts the message as covered and its settled entry names the rule in `statedBy`.
4. **A rule that does more is still stored.** When the new rule also ends another rule, or rests on newer words, it is stored. The rule that states it is then named as replaced, and the conflict check of ADR-0782 decides whether it ends in the same version. Later words win: a rule the owner stated again since is not named.
5. **A check that cannot finish delays a rule and never loses it.** Intake queues the words for the background with `same_words_unchecked`. Background capture defers, or counts a failed attempt, as for its cross-check. On the last attempt it stores the rule, which its cross-check agreed with, and the candidate carries `same_words_unchecked`. The check kept beside the rule (ADR-0959) carries it too, so `lervo knowledge rules show` still says it after the rule applies. A duplicate can be ended later; a dropped rule is lost.
6. **Look again before storing.** A call takes seconds, and the other route can store a rule meanwhile. After each check that asked a model, Lervo looks again and judges only rules it has not seen.

## Options left out

- **Refuse a second rule from one message.** It would drop 79 of the 80 later rules in the real messages below.
- **Compare titles or texts as strings.** The two routes write in their own words. Lervo decides meaning with a model, not with patterns.
- **Give the cross-check these rules too.** It answers whether a rule says what the owner said. Both texts do, so it would have to answer two questions in one verdict.
- **Retire the duplicate afterwards.** Both rules would be delivered until then.

## States, privacy, and failure meaning

- New provider task and usage stage `owner_rule_same_words_check`. The request holds rule texts and the paths where they apply, no rule ID and no owner words. It is admitted as a cross-check is (ADR-0755).
- New field `statedBy` in a settled capture entry: a rule ID. Absent means that no rule from the same words settled it.
- New reasons: `already_stated_from_same_words`, `same_words_unchecked` on words intake left to the background and on a candidate stored without a finished check, and `same_words_rule_waiting` on a candidate stored beside a waiting rule that states it.
- No event gains a field. The message counts in `coveredCount`.
- A rollback keeps every stored rule. Older code reads settled entries without `statedBy`.

## Consequences

- A stored text can differ a little from the one not stored. The stating rule keeps its own words.
- The check leans toward storing. A second text that differs in a scope or a word can still become a second rule, as 10 of 99 did below.
- These cases still leave two rules:
  - The stating rule waits and the new rule also ends another rule. The candidate says so.
  - The new rule keeps the title of the stating rule. Ending that one by its title alone could lose a part, so both stay.
  - The rules are files in the repository, before the store migration, and the new rule also ends another rule. That route has no conflict check.
  - The check fails on every attempt. The candidate says so.
  - The other route stores a rule after the last look and before this one is stored.
  - The owner stated the stored rule again in a later message before the first one was read. Its private source then names only the later message, so the first one no longer finds it.
- A correction and the restatement of a cited rule are not compared. They come from the words of the very rule they replace.
- The two rules in axli stay in force. This decision ends no stored rule.

## Verification

Measured on 2026-12-26 with the check's real instruction, provider, and `background` route (Claude, low effort). Nothing was stored. The rules are the 130 in force in lervo (68) and axli (62). Of these, 104 have a private source.

| Question                                                                              | Result                                             |
| ------------------------------------------------------------------------------------- | -------------------------------------------------- |
| The two axli rules, each against the other, 5 times each way                          | 10 of 10 already stated                            |
| 10 messages with 2 or more rules in force: each rule against the earlier ones         | 79 of 79 different rules kept, the axli pair found |
| 104 rules written again from their kept words, against the stored rule                | 89 already stated, 10 kept, 5 gave no rule         |
| 106 rules against themselves with the longest later sentence of the statement removed | 99 kept, 7 already stated                          |

- Before this change nothing compared these rules, so every one of them would have been stored.
- A second model (`claude-opus-5-5`, high effort) read the 89 rules called already stated. It found nothing lost in 77. In 12 it named a difference of width, such as "the Lervo interface" against "the Lervo ADE".
- Of the 7 removed sentences the check did not miss, 4 give a reason or history. The other 3 restate what the title or the rest of the rule says.
- Cost: 205 calls, median 3.6 s and p95 6.1 s, 2,936 and 6,106 tokens. No call is made unless a rule from the same message exists, and none on a tool call.
- The agent's reply before each message was not kept, so the second writing did not see it.
- Not measured: the installed CLI.

Focused tests:

- `packages/repository-knowledge/test/durable-instruction-same-words.test.ts`: the contract in `packages/repository-knowledge/src/durable-instruction-same-words.ts`.
- `packages/repository-knowledge-runtime/test/instruction-capture-same-words.test.ts`: background capture through `packages/repository-knowledge-runtime/src/instruction-capture-agreed-rule.ts` and `packages/repository-knowledge-runtime/src/instruction-capture-same-words.ts`.
- `apps/cli/test/knowledge-durable-instruction-same-words.test.ts`: intake through `apps/cli/src/durable-instruction-same-words.ts`.
- `packages/repository-knowledge-runtime/test/instruction-capture-held-check.test.ts`: a stating rule that ends with the held one, and one another writer stored meanwhile.
