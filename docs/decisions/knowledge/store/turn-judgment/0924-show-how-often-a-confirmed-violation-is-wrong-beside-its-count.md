# ADR-0924: Show how often a confirmed violation is wrong beside its count

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md) (the attention report, the audit view), [ADR-0744](../0744-escalate-repeated-owner-rule-violations-and-check-lines-at-the-next-tool-call.md) (the prompt line of a repeat), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md) (Visible)
Amended by: [ADR-1133](../delivery-evidence/1133-check-a-suspected-break-in-the-turn-it-stands-in.md)
Related: [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [how often a confirmed turn violation is wrong](../../../../evidence/quality/owner-rule-turn-judge-error.md)

## Context

A turn judgment and its independent check are both answers of a model, and Lervo shows what they confirm as violations the agent committed. Five places print the count: the `owner_rule_violated` and `owner_rule_repeated` attention items, the agent's prompt from the second turn in a day, `lervo knowledge rules violations`, and `lervo knowledge rules report`. None of them says that a confirmation can be wrong.

Of 64 confirmations of four rules, two from each of two projects, read again with their whole turn, 16 were no violation and 3 could not be told. Two changes of the judgment's text were then measured on the same turns, against a bar fixed first. Neither met it.

A second sample then took suspected breaks of the rules in force, without `6521fb1a`, whose scope is being clarified, and without Lervo's promise requirement. 29 rules brought a case. Of 65 confirmations, under 20 rules, 42 were no violation and 1 could not be told. Its numbers replaced the first sample's in what Lervo shows, until those of the check of ADR-1133 replaced them on 2026-12-30.

The two samples disagree on `1bc7d2d1`, a frequent rule that both hold from the same project. The first read 16 of 19 confirmations as breaks, the second none of 15. The samples and the way they were read both differ, so which of the two made the difference is not known.

Cause: the counts state a model's answer without the error that was measured for it. Why the model answers wrongly is not known.

## Decision

- **Each count comes with the measured error.** Every place that shows how many violations were confirmed also says how many confirmations were read again, how many of them were wrong, and how many could not be told.
- **What it says is the measurement, not a rate.** The words name the sample's counts. They say how many rules and projects it came from, and never present a percentage for the rule or the repository at hand, for which none was measured.
- **Unknown stays unknown.** Every count says that the error for its own rule is unknown, before it names the sample. That holds for a rule outside the sample, for one inside it, with 5 to 20 turns read, and for Lervo's promise requirement, so no rule is told apart.
- **One place holds the numbers.** `packages/repository-knowledge/src/owner-rule-turn-judgment-error.ts` states them with their date, and the evidence page holds how they were found. A new measurement replaces both together.
- **The judgment is unchanged.** Its text, its results, holds, send-backs, and the third step's weight evidence stay as they are.

## Rejected alternatives

- **Giving both calls what the turn was asked.** Wrong confirmations fell from 10.5 to 7.0 of 65, and true ones caught fell from 37.5 to 33.0 of 56, for 58% more characters.
- **Naming that a language rule does not cover an action.** Wrong confirmations stayed at 10.5.
- **Rewording the text until this sample passes.** The sample would then measure how well the text fits it.
- **Another model for the check, or two of three answers.** On 240 suspected breaks `sonnet` cut wrong confirmations from 51.4 to 14.6 and `opus` to 6.0, but neither was shown to miss no more true breaks (23.6 missed now, 25.2 and 28.8 then). Two of three `haiku` answers cut them only to 47.3.
- **A check by `opus` that reads the rest of the turn and the open work records.** It cut wrong confirmations from 45.5 to 26.0 of 195 on the sample its text was written on, and from 34.0 to 34.0 of 182 on new turns, for seven times the tokens (measured 2026-12-30).
- **A list of the cases judged wrongly.** Each new case would need another entry, and the next rule would have none.
- **A figure per rule.** The figures would belong to two projects' rules, on 5 to 20 turns each, and rule IDs of one owner would stand in the code.

## Consequences

- About one confirmation in four in the first sample and two in three in the second were read as wrong, and such a break is still held or sent back once. The step between them is no trend: it can come from the reading as well as from the sample. The agent now reads that the count can be wrong; whether that changes what it does is unknown.
- A prompt that carries repeats grows by one sentence for each repeated rule.
- The numbers age with the judge's model and text. They carry their date, and nothing updates them by itself.

## Verification

- `packages/repository-knowledge/test/owner-rule-turn-judgment-error.test.ts`: the sentence and the summary say that the rule's own error is unknown and state the sample with all its outcomes.
- `apps/cli/test/turn-judgment-error-shown.test.ts`: both attention items, their summary lines, the violations report, also with only a send-back, the day's rule report, and reports with nothing confirmed.
- `apps/cli/test/owner-rule-repeat-attention.test.ts`: the prompt line.
- `apps/cli/test/knowledge-rule-enforcement-command.test.ts`: the sample in the day report's JSON.
- **On the host.** After the release, `lervo knowledge rules violations`, `lervo knowledge rules report`, and an agent's prompt with a repeat show the sentence.
