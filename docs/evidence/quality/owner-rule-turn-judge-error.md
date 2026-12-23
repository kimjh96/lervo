# How often a confirmed turn violation is wrong, 2026-12-24

Status: `measured`
As of: 2026-12-24

This page records how often the violations that installed turn judgments confirmed were wrong, and two changes of the judgment's text that did not make them right more often. [ADR-0924](../../decisions/knowledge/store/turn-judgment/0924-show-how-often-a-confirmed-violation-is-wrong-beside-its-count.md) rests on it. The [2026-12-06 replay](owner-rule-turn-judge-replay.md) measured the judge before it was installed, against another audit.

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

## Limits

- **Four rules, each from one project.** No rule was read in both projects, and 5 to 20 turns of a rule give it no rate. How often a confirmation of another rule, or in another repository, is wrong is unknown.
- **Not a rate over all turns.** Half of the turns were drawn because the judge had confirmed them. The second table compares texts and says nothing about how often a turn is judged wrongly.
- **The truth is a model's reading.** A person read none of the 125 turns for this count.
- **Past turns.** The second table used the rules' text of 2026-12-24 and left out the work records a turn wrote.
- **Lervo's promise requirement** was not in the sample. Its own [replay](turn-promise-replay.md) was read by hand before it was installed.

The turns, the readings, and the scripts stay on the owner's Mac in `~/.lervo/audits/nari/pli_de55ef7e/` and `~/.lervo/audits/noel/pli_991019fa/`.
