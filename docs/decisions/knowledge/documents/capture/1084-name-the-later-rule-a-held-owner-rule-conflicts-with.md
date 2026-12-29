# ADR-1084: Name the later rule a held owner rule conflicts with

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0959](0959-keep-what-a-rule-check-compared-beside-the-rule.md) (the check's answer has one more field, `laterConflicts`)
Related: [ADR-0938](0938-correct-an-owner-rule-from-the-words-kept-beside-it.md) (a correction held or stopped for the owner's later words), [durable-instruction intake](../../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md#correcting-a-rule-from-its-kept-words), `pli_19a49fed`

## Context

The owner's later words win. A rule from older words is therefore held when it would replace, or contradict, a rule the owner stated since. The result and the kept record said only `later_owner_words_kept`.

On 2026-12-25 a correction of `rule_f4d0bad6` was held that way (`kcap_191f0327`). When it was submitted, 46 of the rules in force rested on later words. Which of them it conflicted with was written nowhere, so nobody could judge whether the hold was right, or submit a text that avoids the conflict. The stored answer of that hold has no name, so its rule stays unknown.

Two places dropped it:

- **The independent check** is given every later rule with its text, but its answer had no place for the one that conflicts.
- **Lervo's own comparison of times** finds the later rules by ID and then used only whether there were any.

## Decision

1. **The check names the rule.** When it refuses with `later_owner_words_conflict`, its answer lists in `laterConflicts` each later rule, by the path it was given, with the text of that rule and the text of the proposed rule that conflict.
2. **Lervo verifies what is named.** A rule the check was not given is dropped. A quote that does not stand in the text it is said to come from becomes `null`, and the rule stays named. What is named never changes the verdict.
3. **Every such outcome keeps the rules.** `laterRules` is in the intake result, in the held record, and in the result of a waiting correction that is stopped when it is applied. Each entry says why the later rule wins, and when the owner said it.
4. **No named rule is unknown, not none.** The hold stands. The list is empty, and what the owner and agents read says that the rule is unknown.

## States, privacy, and failure meaning

`laterRules[]` has `ruleId`, `saidAt`, `reason`, `laterText`, and `ruleText`. All fields are additive.

| Reason              | Meaning                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `contradicts`       | The independent check found that the two conflict. The texts are its verified quotes.    |
| `would_be_replaced` | Storing the rule would end one the owner stated later. Lervo compared times, so no text. |
| `not_compared`      | The owner stated it after the correction's words, and no check has compared the two.     |

- `saidAt` is `null` when this Mac does not know when the owner said it.
- The quotes are rule text, never the owner's words. They stay in the private held record (0600) and in the command's output. No event carries them.
- The effect notice of a stopped correction names the rule IDs in `targets` and in its reason. The reason names whole IDs up to the length of a notice, and then how many more there are.
- `lervo knowledge instruction capture` prints one line for each later rule, and the attention report names the command that shows it.

## Options left out

- **Ask the check a second time which rule it meant.** It costs a call, and a later account is not what the refusal rested on.
- **Name every later rule the check was given.** 46 names tell no more than none.
- **Free text for the reason.** Nobody could verify it. The two quotes show the conflict.

## Limits

- The quotes are real, but that the two texts conflict is the check's judgment.
- A held record from before this change has no `laterRules`. It reads as unknown.
- The check's instruction has a bound of 8,192 characters, and this change leaves 7 free. A longer one is refused before the call, and no rule is stored in the background. `packages/repository-knowledge-runtime/test/instruction-capture-held-check.test.ts` fails then.

## Verification

The product's own check was called with a real provider on 2026-12-29, with the instruction before and after this change:

| Case                                                    | Calls each | Refused before / after | Right rule named before / after |
| ------------------------------------------------------- | ---------: | ---------------------: | ------------------------------: |
| 10 invented rules that conflict with a later one, twice |         20 |                20 / 20 |                          0 / 20 |
| 10 invented rules without a conflict, twice             |         20 |                  0 / 0 |     none named, as it should be |
| The correction of 2026-12-25, repeated                  |          6 |                  6 / 6 |                 0 / 6, one rule |

- Both quotes stood in their texts in 20 of the 20 conflicts. The median call took 4.9 seconds before and 5.4 after.
- The repeated correction was given today's text of the 46 rules that were later then. All 6 answers named one rule, `rule_d098c545`, which left the decision on scroll fixes to the owner. That rule has ended since. Without it, 6 of 6 calls agreed. This points to that rule but does not prove what the check of 2026-12-25 meant.

- `packages/repository-knowledge/test/durable-instruction-later-conflict.test.ts`: which rules and quotes count, in `packages/repository-knowledge/src/durable-instruction-later-conflict.ts`, and that an unusable list leaves the verdict.
- `apps/cli/test/knowledge-durable-instruction.test.ts` and `apps/cli/test/knowledge-durable-instruction-correction.test.ts`: the result and the held record name the rule, on both ways to a hold.
- `apps/cli/test/knowledge-durable-instruction-waiting-correction.test.ts`: the notice of a stopped correction names it.
- `packages/repository-knowledge-runtime/test/instruction-capture-stage.test.ts`: the same for background capture, through `packages/repository-knowledge-runtime/src/instruction-capture-later-rule.ts`.
- `apps/cli/test/held-restatement-attention.test.ts`: the lines the owner and agents read, and the unknown case, in `apps/cli/src/held-capture-attention-text.ts`.
