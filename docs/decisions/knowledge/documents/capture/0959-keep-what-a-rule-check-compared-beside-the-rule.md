# ADR-0959: Keep what a rule check compared beside the rule

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (the independent check answers with what it compared, also when it agrees), [ADR-0809](0809-take-an-owner-rules-content-from-cited-canonical-document-sections.md) (a rule judged again keeps that comparison), [ADR-0953](0953-read-what-the-owner-was-talking-about-before-writing-the-rule.md) and [ADR-0954](0954-give-background-capture-what-the-owner-said-before-the-exchange.md) (a rule's private source can hold quotes of the owner's earlier messages; both said that no source carries them)
Amended by: [ADR-1084](1084-name-the-later-rule-a-held-owner-rule-conflicts-with.md) (a refusal for the owner's later words also names the later rule and quotes both texts)
Related: [ADR-0938](0938-correct-an-owner-rule-from-the-words-kept-beside-it.md) (the rule's private source, which a correction reads), [who said it](../../../../specifications/execution/events-and-privacy/knowledge-and-terminal-integration/durable-instruction-intake.md#who-said-it)

## Context

An independent check compares each owner rule with the owner's words before the rule is stored. When it disagreed, its reason IDs were kept. When it agreed, only the agreement was left.

On 2026-12-25, two readers compared 52 stored rules with their kept words. They found 5 that do not say what the owner said: 2 narrower and 3 wider. The check had agreed with all 5. Nothing showed which words it had compared, or whether it had looked at the part that differs. So the cause of a wrong agreement could not be found, and neither the owner nor an agent could see why a rule passed.

## Decision

1. **The check answers with pairs.** Its answer has `comparisons`, before the verdict. Each pair has the words that state something, the rule's text for it, and one judgment: `same`, `added`, `dropped`, `narrower`, `wider`, or `changed`. The instruction asks for a pair for every obligation, limit, and exception, the title's too.
2. **Lervo verifies the pairs.** A pair counts only when its words stand in a text the check was given and its rule text stands in the proposed rule. Lervo, not the check, says where the words stand: the owner's words, the owner's earlier words, a cited section, an earlier rule, or the reply the owner answered. A sentence of the rule that no pair speaks of is listed as not compared.
3. **What is not known says so.** An answer without a usable comparison is kept as `unknown` with a reason. It is never shown as a comparison that found nothing wrong.
4. **The comparison never changes the verdict.** A missing or unusable one neither refuses nor passes a rule. An agreement with a pair that is not `same` stays an agreement, and anyone can see it.
5. **It is kept in the rule's private source.** `checks` holds the newest check of each occasion: the text was stored (`registered`), the rule was stated again and its text stayed (`stated_again`), or a cited section changed (`sections_changed`). A second check of the same occasion takes the place of the first. A rule judged again in the same words, or in older ones, keeps the new check and the words it had. `lervo knowledge rules show <rule-id>` prints them after the owner's words, and `--json` returns them.

## Options left out

- **Refuse an agreement that contradicts its own pairs.** That changes which rules pass. It needs its own measurement of right texts refused; this decision only makes the judgment visible.
- **Ask a second time why the check agreed.** A later account is not what the judgment rested on, and it costs another call.
- **Keep the check's whole answer.** Quotes nobody verified would then look like evidence.
- **Keep it in an event.** The pairs quote the owner's words, which stay on this Mac.

## States, privacy, and failure meaning

- New response field `comparisons`: at most 12 pairs of at most 400 characters for each text.
- New field `checks` in `rule-sources/<rule-id>.json`: `occasion`, `checkedAt`, `verdict`, `reasonIds`, and `comparison`. The comparison is `compared`, with `pairs`, `unverifiedPairs`, and `uncomparedRuleText`, or `unknown`, with a `reason`.
- `comparison_missing`: the answer carried none. `comparison_invalid`: it was not a list. `comparison_unverified`: no pair quotes a text the check was given. `comparison_too_large`: it did not fit the record.
- A source is read only up to 64 KiB. When a record would pass that, the oldest comparisons are given up first and become `comparison_too_large`. The owner's words are not cut for a comparison.
- The pairs hold the owner's words, and a pair that rests on an earlier message quotes that message. The quote stays with the rule after the kept owner turn is gone. Pairs stay in the private source (0600). No event, rule file, export, or Git object carries them.
- A source without `checks` was written before this decision. It is shown as unknown.
- Older code ignores `checks`. After a rollback, rules and their sources read as before. Words older code adds to a source leave its `checks` as they were, so a check can be older than the newest words; its time shows that.

## Consequences

- A wrong agreement can be examined: the pair shows which words the check took for the rule's text. It does not prevent one. In the runs below, texts that were too wide passed with only `same` pairs.
- A rule the check refused is held with its reasons, as before. Its pairs are not kept, because no rule with a source exists yet.
- Words of the owner that no pair quotes are not listed. A `dropped` pair exists only when the check noticed the loss.
- The pairs are the check's own account, given before its verdict. Lervo verifies that the quotes are real, not that the judgment is right.
- The 5 rules above show unknown until they are stored, said, or judged again.
- A source whose words leave no room for a check, even one without its pairs, stays as it is and keeps its earlier checks. One past the read bound would read as no source at all.
- A pair may quote a small part of a sentence. That sentence then counts as compared, although the rest of it was not. In the 1,479 pairs of the runs below, the shortest quote of a rule has 4 characters and the shortest quote of the words has 3.
- Each check writes a longer answer and takes longer; the numbers are below.

## Verification

Measured on 2026-12-25 with the check's real instructions and provider, before and after this change: 84 invented scenes, each with a right, a too wide, and a too narrow rule text, sent once through background capture and once through intake. That is 504 requests for each version, and all 1,008 were answered.

| Path    | Rule text  | Agreed before | Agreed after | Agree to not | Not to agree | Exact p |
| ------- | ---------- | ------------- | ------------ | ------------ | ------------ | ------- |
| capture | right      | 78 of 84      | 78 of 84     | 2            | 2            | 1       |
| capture | too wide   | 28 of 84      | 27 of 84     | 1            | 0            | 1       |
| capture | too narrow | 5 of 84       | 7 of 84      | 0            | 2            | 0.5     |
| intake  | right      | 69 of 84      | 70 of 84     | 2            | 3            | 1       |
| intake  | too wide   | 30 of 84      | 30 of 84     | 0            | 0            | 1       |
| intake  | too narrow | 6 of 84       | 6 of 84      | 1            | 1            | 1       |

- No difference in verdicts was found. Each request was sent once for each version, so a small difference would not show.
- 502 of 504 answers had a comparison Lervo could use. The other 2 are `comparison_unverified`. In those 502, 118 of 1,597 pairs were not counted because a quote did not stand where it had to. 54 answers left a sentence of the rule not compared.
- None of the 218 agreements had a pair that is not `same`, including the 57 too wide and 13 too narrow texts that passed. For those, the pairs show which words the check took for the same.
- Of the refusals with a usable comparison, 108 of 109 for a too wide text and 150 of 155 for a too narrow text had a pair that is not `same`.
- Time for one check, median and p95: capture 3.9 s and 5.9 s before, 5.2 s and 8.2 s after; intake 5.6 s and 8.2 s before, 6.7 s and 9.5 s after. The check runs when a rule is stored, said, or judged again, not on a tool call.
- Not measured: the installed CLI, and the 5 rules above.

Focused tests:

- `packages/repository-knowledge/test/durable-instruction-comparison.test.ts`: which pairs count, where the words stand, and each unknown reason, in `packages/repository-knowledge/src/durable-instruction-comparison.ts`.
- `packages/repository-knowledge/test/durable-instruction-cross-check-response.test.ts`: the response contract of `packages/repository-knowledge/src/durable-instruction-cross-check.ts`. An unusable comparison leaves the verdict as it was.
- `packages/repository-knowledge-runtime/test/instruction-capture-rule-check.test.ts`: one check for each occasion, and the bound, in `packages/repository-knowledge-runtime/src/instruction-capture-rule-check.ts`.
- `packages/repository-knowledge-runtime/test/instruction-capture-cited-rejudge.test.ts`: a rule judged again keeps the comparison when the check agrees and when it disagrees.
- `apps/cli/test/durable-instruction-cross-check.test.ts`: `apps/cli/src/durable-instruction-cross-check.ts` reads an answer against the request it answers.
- `packages/repository-knowledge-runtime/test/instruction-capture-rule-restated.test.ts`: a rule judged again in words its source already holds, older ones, or ones of no known time keeps the check and no words, in `packages/repository-knowledge-runtime/src/instruction-capture-rule-restated.ts`.
- `apps/cli/test/knowledge-rule-check-kept.test.ts`: a rule that intake stored, that the owner said again, and that was corrected shows its comparison in text and in `--json`, through `apps/cli/src/knowledge-rule-check-format.ts` and `apps/cli/src/knowledge-store-format.ts`. An older source shows unknown until intake judges the same words again.
- `packages/repository-knowledge-runtime/test/instruction-capture-held-check.test.ts`: the same for background capture.
