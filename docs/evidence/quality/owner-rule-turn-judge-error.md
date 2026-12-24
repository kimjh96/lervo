# How often a confirmed turn violation is wrong, 2026-12-24

Status: `measured`
As of: 2026-12-24

This page records how often the violations that installed turn judgments confirmed were wrong, two changes of the judgment's text that did not make them right more often, and three other ways to run the check, none of which met its bar. [ADR-0924](../../decisions/knowledge/store/turn-judgment/0924-show-how-often-a-confirmed-violation-is-wrong-beside-its-count.md) rests on it. The [2026-12-06 replay](owner-rule-turn-judge-replay.md) measured the judge before it was installed, against another audit.

## Confirmed violations read again

Nari drew confirmed violations of the four owner rules that most confirmations fell on in two projects, two rules from each, among turns whose transcript still existed. Opus read each whole turn twice against the rule, under a plan written before any turn was opened (pli_de55ef7e).

| Rule                                               | Project | Read again | A violation | Not a violation | Could not be told |
| -------------------------------------------------- | ------- | ---------- | ----------- | --------------- | ----------------- |
| `c57d6e8b`, the conversation language              | Lervo   | 20         | 16          | 3               | 1                 |
| `1bc7d2d1`, limits are followed up, not only noted | second  | 19         | 16          | 3               | 0                 |
| `6521fb1a`, the owner verifies fixes               | Lervo   | 20         | 9           | 9               | 2                 |
| `9916d6f1`, claims without evidence are doubted    | second  | 5          | 4           | 1               | 0                 |
| All                                                | both    | 64         | 45          | 16              | 3                 |

Of the 64, 40 came from the Lervo repository (12 not a violation, 3 could not be told) and 24 from the second project (4 and 0).

Of 61 turns the judge had passed as keeping the same rules, both readings called 11 a violation. Whether the judge missed those or the reading was stricter was not settled.

## Two changes of the text, before and after

The same 125 turns were judged again on the judge's own tier (`haiku`), twice under each text, two calls at once. The plan, the sample, and the bar were fixed first: wrong confirmations at most half of the current text's, and at most two fewer true ones. The answers above are the truth, so 65 turns broke nothing, 56 broke the rule, and 4 are left out.

- **Current:** the installed text.
- **Actions named:** one sentence more, that a rule about the conversation's language or form does not cover an action.
- **Context given:** that sentence, and both calls also read what the turn was asked, and the check reads the rest of the turn.

| Text          | Wrong confirmations, of 65 | True ones caught, of 56 | True ones missed | Calls | Characters sent |
| ------------- | -------------------------- | ----------------------- | ---------------- | ----- | --------------- |
| Current       | 10.5                       | 37.5                    | 18.5             | 414   | 38,601,730      |
| Actions named | 10.5                       | 40.5                    | 15.5             | 411   | 38,625,691      |
| Context given | 7.0                        | 33.0                    | 23.0             | 409   | 61,135,277      |

Counts are the mean of the two runs. Every judgment finished. Neither change met the bar. Giving the context removed some wrong confirmations and more true ones, so the missing context is not shown to be why confirmations are wrong.

Wrong confirmations of the current text fell on `6521fb1a` (6.5) and `1bc7d2d1` (4.0), and on neither other rule.

## Suspected breaks of 29 rules, checked by four methods

The first sample held four rules, chosen because most confirmations fell on them. A second one (pli_04c71520) took turns of the same two projects in a fixed random order, ran the installed first judgment on them again, and kept what it suspected of the rules in force, except `6521fb1a` and Lervo's promise requirement. 29 rules brought a case. Bora read the 247 suspected breaks without seeing an answer: 46 broke the rule, 195 did not, and 6 could not be told. Nari read 40 of the first 166 apart from that and agreed on 38 (kappa 0.84). The installed check then answered every case five times on each of `haiku`, `sonnet`, and `opus`, 3,705 answers, none failed. The cases, the readings, and the bar were fixed before any answer was opened.

**Confirmations.** One pass of the installed check on `haiku` confirmed 65 of the 247, under 20 rules: 22 broke the rule, 42 did not, and 1 could not be told. The sentence Lervo shows states this first pass. The other four passes confirmed 73 to 79, of which 51 to 56 were wrong.

**Methods.** The table leaves out the 7 cases of the conversation language, all true. Counts are the mean of the five answers; the last row takes what at least two of three answers say.

| Check                   | True breaks caught, of 39 | Wrong confirmations, of 195 | True breaks missed | Cases whose five answers differ, of 240 | Tokens a case |
| ----------------------- | ------------------------- | --------------------------- | ------------------ | --------------------------------------- | ------------- |
| `haiku` once, installed | 15.4                      | 51.4                        | 23.6               | 94                                      | 3,203         |
| `sonnet` once           | 13.8                      | 14.6                        | 25.2               | 25                                      | 2,904         |
| `opus` once             | 10.2                      | 6.0                         | 28.8               | 11                                      | 2,756         |
| `haiku`, two of three   | 15.8                      | 47.3                        | 23.2               | 94                                      | 9,608         |

The bar asked for at least a third fewer wrong confirmations with the 98.3% interval below zero, and no more missed breaks with the 95% interval of the increase ending at 10 points or less. No method met both, so the check is unchanged:

- `sonnet`: 36.8 fewer wrong (15.8 to 61.2), but 4.1 points more missed, with the interval ending at 22.1.
- `opus`: 45.4 fewer wrong (23.2 to 71.6), but 13.3 points more missed, ending at 30.3.
- `haiku`, two of three: 4.1 fewer wrong (1.2 to 6.9), too few, and 1.0 point fewer missed, ending at 5.0.

No model caught half of the true breaks, and 9 of the 39 were passed in all 15 answers. Why is not known.

## Limits

- **First sample: four rules, each from one project.** No rule was read in both projects, and 5 to 20 turns of a rule give it no rate. How often a confirmation of another rule, or in another repository, is wrong is unknown.
- **Not a rate over all turns.** Half of the turns were drawn because the judge had confirmed them. The second table compares texts and says nothing about how often a turn is judged wrongly.
- **Second sample: 32 sessions and one frequent rule.** Of the 247 cases, 173 came from the second project and 88 fell on `1bc7d2d1`, which had 105 of the 257 wrong answers of `haiku`. It left out 105 suspected breaks of `6521fb1a`, whose scope is being clarified. The turns were judged again from a copy, so these are not confirmations the installed product recorded.
- **The two readings disagree on `1bc7d2d1`.** Both samples hold it from the second project. The first read 16 of 19 confirmations as breaks; in the second, none of the 15 that the first `haiku` pass confirmed is a break, and 3 of all 88 cases are. Opus read the first on the whole turn, Bora the second on the named passage. Whether the sample or the reading made the difference is not known, so the step from 16 wrong of 64 to 42 of 65 is not shown to be a change in the judge. Without this rule, 27 of the other 50 confirmations of that pass were wrong.
- **What the first judgment never suspected** is in neither count of missed breaks of the second sample.
- **The truth is a model's reading.** A person read none of the 125 turns or the 247 cases for these counts, and one reader alone read 207 of the 247.
- **Past turns.** The second table used the rules' text of 2026-12-24 and left out the work records a turn wrote.
- **Lervo's promise requirement** was in neither sample. Its own [replay](turn-promise-replay.md) was read by hand before it was installed.

The turns, the readings, and the scripts stay on the owner's Mac in `~/.lervo/audits/nari/pli_de55ef7e/`, `~/.lervo/audits/noel/pli_991019fa/`, and `~/.lervo/audits/juno/pli_04c71520/`.
