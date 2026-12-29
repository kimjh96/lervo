# ADR-1060: Count a repeat when the same mistake returns, not when the same file does

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0895](0895-judge-repeats-over-one-look-back-and-say-why-a-result-came-back.md) (decisions 1 to 3: the look-back, the share of files, and the baseline)
Related: [ADR-0885](0885-keep-why-a-review-sent-work-back-as-its-authors-lesson.md), [ADR-0875](../turn-judgment/0875-record-each-judgment-calls-tokens-and-report-them-beside-the-agents.md), [agent memory performance](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md#how-the-report-counts), pli_707a9270758b517683495783, pli_82151ee5a9897eab5c374cf7

## Context

A lesson of why work went back should keep its agent from making the same mistake again. ADR-0895 measured this by files: a repeat was a file on which the same agent had been corrected in the 24 hours before.

That measure does not tell a repeated mistake from an ordinary edit. From 2026-12-23T00:17Z, over 5.1 days of the installed build on the owner's Mac:

| Works of the lervo project                                                      | Works | Share of files that repeat |
| ------------------------------------------------------------------------------- | ----- | -------------------------- |
| Corrected                                                                       | 143   | 20.1%                      |
| Never corrected, counted the same way                                           | 229   | 22.2%                      |
| Corrected, with a repeated file and a lesson delivered before it: 37 pairs read | 37    | 2 were the same mistake    |

Agents work on the same files all day, so the files repeat whether or not a mistake does. It also chose the window by when a work first had a result, not by when it was corrected.

## Decision

1. **A repeat is a mistake.** Each time a work that is not a review is sent back by someone other than its worker is one correction, counted at the time it was sent back. It repeats when its reason names the same specific mistake as a reason the same agent was given before, for another work. The same defect of the same change found again is not a repeat, and neither is only the same file, feature, or general virtue.
2. **It is compared with the 30 days before it.** The words of a send-back are kept for 30 days, so an older correction could not be compared anyway. It is compared with the 10 newest different reasons. The report reads the work changes from the newest back to that time, never the whole history.
3. **A separate judge answers, only when asked.** `lervo agent memory report --judge` asks the provider's strong model in a session with no tools. It reads the reasons only, and gives one answer for each earlier reason. A repeat counts only when the answer quotes words that stand in both reasons. Without `--judge`, the report calls no model and counts the verdicts already kept in `.lervo/state/knowledge/repeated-mistakes.json`. No hook and no resident asks.
4. **What is not known is counted beside the share.** The share is repeats over judged corrections. A correction without kept words, without a verdict, or with an unclear answer is counted by its reason, and the share is also given as if none and as if all of them repeated. A target whose verdict those could turn is `undecided`.
5. **The baseline is a value.** The window stays the seven days before v0.105.3 was installed, but its words leave after 30 days, so its counts are written in the code with the judge and the question that gave them. Verdicts of another judge or question are never counted with them. The target stays at most half the baseline, judged with at least 30 judged corrections in each window.

## Baseline

2026-12-15T14:19Z to 12-22T14:19Z holds 226 corrections. Two had none before them, 26 have no kept words, and 198 were judged with Opus.

| Answer                  | Corrections |
| ----------------------- | ----------- |
| Repeats a mistake       | 136         |
| Different               | 59          |
| The same change again   | 1           |
| Unclear                 | 2           |
| **Share of 196 judged** | **69.4%**   |

The target is at most 34.7%. With the 28 undecided ones, the baseline lies between 60.7% and 73.2%.

These are the answers of the code this decision ships. A script with the same question had read the same 198 a few hours before. The two gave the same answer for 188 (94.9%); 6 changed from a repeat to different and 4 the other way, so one reading of a window moves by about a point.

## How far the judge can be trusted

Nari read reasons without seeing any answer, twice.

- **38 cases, used to choose the question.** The first question, one answer for all earlier reasons, agreed on 2 of 6 sets. One answer for each earlier reason agreed on 6 of 6 sets and 28 of 32 pairs. The question was changed after reading Nari's remarks on these cases, so they do not prove it.
- **24 new sets, 12 from each window.** Of the 23 that Nari could decide, the judge agreed on 21. It found 15 of the 16 repeats, each with an earlier reason Nari also named, and called 1 of the 7 others a repeat.
- **The line is not sharp.** Nari marked 15 of the 24 as open to another reading, most often whether handing work over while it conflicts with `main` is a mistake. On the 8 that were clear and decided, the judge agreed on all.

## What a repeat does not show

A random 100 of each window's corrections with kept words were also compared with reasons other agents had been given, by the same judge, question, and look-back.

| Window                            | Repeats a reason of the same agent | Repeats a reason of another agent |
| --------------------------------- | ---------------------------------- | --------------------------------- |
| 2026-12-15T14:19Z to 12-22T14:19Z | 66 of 98 (67.3%)                   | 64 of 98 (65.3%)                  |
| 2026-12-23T00:17Z to 12-28T02:50Z | 73 of 100 (73.0%)                  | 63 of 100 (63.0%)                 |

Two corrections of the first window had an unclear answer against the agent's own reasons and are left out of both columns. So most of what the share counts are kinds of mistake the whole team makes, and little of it is particular to one agent. The share answers "was this kind of mistake already pointed out to this agent", never "does this agent repeat itself more than others". How much of the level near 65% is a generous judge is unknown.

## Consequences

- 69.4% is not comparable with the 21.7%, 67.8%, or 85.6% reported before.
- One reading of a window costs about 13 seconds, 12,800 input tokens, and 1,600 output tokens a correction. A later reading asks only about corrections without a verdict.
- Without `--judge` the report takes as long as before. On the owner's Mac under load (load average 22 to 25 on 10 cores), with a store of 38,276 work changes and a window of 5.1 days, three alternating runs each took 53.6, 73.6, and 76.7 seconds on v0.108.0 and 58.0, 60.3, and 79.0 seconds with this change. CPU time was 25.8 to 26.5 against 24.7 to 25.9 seconds. Peak memory was 489 to 531 MB against 560 to 592 MB; the first is the packaged CLI and the second an unpackaged build, so how much of that rise is this change is unknown.
- The provider's name for its strong model can move to a new model. Then the kept baseline and new verdicts come from different judges under one name; the report cannot see this.
- A window older than 30 days that was never judged can no longer be judged. It reads as corrections without words, never as corrections without a repeat.

## Verification

`apps/cli/src/agent-memory-report-command.ts` carries out decision 3's command, and `apps/cli/src/repeated-mistake-baseline.ts` holds decision 5's counts.

Tests cover which corrections count, the look-back and how much of the history is read, the reasons one is compared with, the quotes, the kept verdicts, the runs that stop, and the command with and without `--judge`. `packages/repository-knowledge-runtime/test/repeated-mistake-questions.test.ts` holds decision 2's look-back and its reading.

Repeats did not fall in the first 5.1 days after v0.105.5 was installed. The script read both windows with the same judge and question on 2026-12-28, before the shipped code gave the baseline above:

| Window                            | Asked | Judged | Repeats     | 95% interval   |
| --------------------------------- | ----- | ------ | ----------- | -------------- |
| 2026-12-15T14:19Z to 12-22T14:19Z | 198   | 196    | 138 (70.4%) | 63.7% to 76.4% |
| 2026-12-23T00:17Z to 12-28T02:50Z | 266   | 266    | 193 (72.6%) | 66.9% to 77.6% |

The difference is +2.1 points, with a 95% interval of -6.2 to +10.5. The intervals treat corrections as independent, though one work can hold several, so they are somewhat too narrow. A small fall or rise is not ruled out; a fall to half is, for these days. The full 7 days are read under pli_82151ee5a9897eab5c374cf7.

**Where the 193 lessons stopped.** Each repeat is joined to the lesson its earlier correction left, by agent and by time, and to the deliveries of that lesson's full text:

| Furthest the lesson came before the result was handed in | Repeats    |
| -------------------------------------------------------- | ---------- |
| No lesson was kept                                       | 3 (1.6%)   |
| Kept only after the result                               | 3 (1.6%)   |
| Kept, never delivered                                    | 12 (6.2%)  |
| Delivered only before the work began                     | 60 (31.1%) |
| Delivered during the work, not named as used             | 45 (23.3%) |
| Delivered during the work, named as used                 | 70 (36.3%) |

So the lesson had been delivered before 175 of the 193 repeats (90.7%), and delivery alone did not stop them. This does not show that the lesson arrived before the faulty line was written, or that the agent applied it: "named as used" is the agent's own word.
