# ADR-1201: Leave a summary's growth to the open work it carries

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1095](1095-ask-a-compaction-for-the-state-of-the-work-and-an-index.md) (the fix it started again on the second day stops, and the condition that starts one is replaced)
Related: [ADR-1168](1168-start-a-session-past-the-transcript-bound-with-its-earlier-sessions-context.md) (a replaced session carries the summary on), [ADR-0821](0821-start-a-resting-agents-next-session-fresh-past-a-transcript-bound.md), `pli_a2d17da6`, `pli_42a746d3`

## Context

The owner asked, as work of the highest priority, that summaries grow no more without losing what they hold. ADR-1095 was the attempt. **Growing no more was not reached.** On the third installed day 25 of 28 conversations with at least three compactions still grew.

The same count over three days, sizes estimated from the text, 95% intervals over conversations:

| Measure                                             | First day         | Second day        | Third day, 21 hours |
| --------------------------------------------------- | ----------------- | ----------------- | ------------------- |
| Compactions, conversations                          | 513, 34           | 485, 42           | 425, 35             |
| Median summary, tokens                              | 17,998            | 17,737            | 19,085              |
| Growth for each compaction, mean over conversations | +641 (530 to 775) | +441 (329 to 568) | +340 (248 to 436)   |
| Median of each conversation's last summary, tokens  | 13,687            | 13,522            | 16,637              |
| Binding items missing three compactions later       | 6 of 476          | 4 of 475          | not counted         |

The third day ran from 2026-12-31T04:46:39Z to 2027-01-01T01:50Z. The second leaves out 39 compactions of three removed transcripts. On it, summaries past 250,000 tokens held 65.0% of the facts used later (60.6 to 68.6), against 64.4% on the first.

**What grows was not known.** ADR-1095 found that lines without a record's number grew most and had not read what they were about. In nine conversations of the third day, a model read the first, the middle, and the last summary line by line, 11,775 pieces, once each:

| Kind of line                          | Growth for each compaction | The part without a record's number |
| ------------------------------------- | -------------------------- | ---------------------------------- |
| The agent's own open work             | +153 (81 to 214)           | +75                                |
| Words, promises, and rules that bind  | +131 (89 to 171)           | +93                                |
| Methods: commands, traps, environment | +82 (42 to 122)            | +78                                |
| The index of names                    | +29 (14 to 46)             | +22                                |
| Finished work                         | +6 (-13 to 30)             | +1                                 |
| Others' work and headings             | +8                         | +2                                 |
| All                                   | +409 (304 to 506)          | +272                               |

So little of the growth is finished work. Read another way, lines that nobody seems to need any more grow by 57 (-39 to 154), 14% of it, and half of the growth (+208) stands nowhere but in the summary.

## Decision

**The instruction of ADR-1095 stays as it is, and nothing is built to hold the size down.** Of the ways tried, some lose facts that the agent goes on to use, and none was shown to stop the growth:

| Way                                                          | Growth for each compaction         | Facts used later that it drops                                                             |
| ------------------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------ |
| Nothing more, as now                                         | +409                               |                                                                                            |
| Drop the lines that nobody seems to need                     | +351, size 12% less                | 5% (115 of 2,102)                                                                          |
| Drop what the summary says twice, too                        | +332, size 14% less                | 7% (147)                                                                                   |
| Put a record's number in place of what the record also holds | +209, size 48% less                | 34% (721), to be looked up again                                                           |
| Drop what has gone unused for 6 to 15 compactions            | not measured                       | 19.5% of such facts were used in the next six                                              |
| Tell the author to rewrite the notes of open work            | no stop in 3 conversations         | no loss seen in 628 facts                                                                  |
| Let the author hand the notes of resting work to Lervo       | no stop in 4 conversations         | not measured                                                                               |
| Let Lervo take the blocks of resting work out                | stopped in 1 of 4, one grew faster | not measured                                                                               |
| Replace the conversation earlier                             | starts again                       | 79 of 160 binding items, unless the summary is carried, which starts the size where it was |

The first four rows are computed on the nine conversations. "Facts used later" are the IDs, commits, paths, flags, and numbers that stood in lines of one class alone and that the agent wrote again later that day.

The gain would be small. Summaries took 10.8% of the second day's cost, so the strongest way saves at most 5.2% of a day, before the cost of looking things up again. The owner also asked that quality not be traded for size. Where the two requests meet, this decision keeps the content and gives up the size.

**A fix starts again when a whole day, counted the same way, shows one of these:**

- The mean growth for each compaction is above the second day's +441 tokens.
- The median of each conversation's last summary is above 25,000 tokens, half more than on the third day. This one sees growth that is steady.
- Finished work is more than 10% of the growth. It was 1.5% here.
- More than 3% of the binding items are missing three compactions later. It was 1.3% and 0.8%, and 6.4% before ADR-1095.

They replace ADR-1095's condition, which the second day met and which a growing share of cost alone can meet. `pli_972574ee` counts the day of 2027-01-08 against all four.

## What it costs

- **The first request after a compaction is larger.** In the sessions that worked on both days, it held 8,023 tokens more (4,964 to 10,924) on the day from 2026-12-30T14:42Z than on the first installed day. The summary was 7,859 of them.
- **A replaced conversation no longer starts small.** In the one seen so far, the first request held 103,980 tokens. The same agent's last compaction before it left 105,556. Before ADR-1168 a replaced conversation began with 25,000 to 50,000.

**A carried context past the compaction limit was compacted first and did not fail, in the one case tried.** Lervo sets no bound of its own: `claudeContextCarriable` in `packages/adapter-claude/src/hosted-session-continuation.ts` asks only whether the record's last 256 MiB hold a compaction, and `apps/cli/test/hosted-session-rotation.test.ts` covers the launch that carries and the one that says why it does not. The new session starts with what resuming the earlier one would have sent, plus the start's text. Claude Code compacts when that passes its own limit for the model. Of 1,384 compactions in the three days none began below 200,000 tokens: the least was 340,901, the median 368,269, and the most 389,655.

The largest was tried twice. A copy of that conversation, cut just before it compacted, was forked as the launch forks it, with text added for the start, and held 408,882 tokens. The second trial gave the compaction ADR-1095's instruction. Claude Code 2.1.358 compacted first, in 73 and 77 seconds, and the first answer's request held 58,228 and 59,529 tokens. What bound the agent in the summary before was looked for in the second trial's summary and in the one the real conversation wrote at the same place, reading each twice: 1 of 77 items was missing in the trial, a note on how to run a command, and 0 of 69 in the real one.

## Limits

- The kinds were read by one model once, and nobody checked them against a second reading.
- The nine conversations are mostly those that grew most, so their +409 is above the day's +340.
- The third day has 21 hours.
- What happens after hundreds of compactions in one conversation is unknown. ADR-0821 replaced none before its transcript passed 256 MiB, and the largest summaries of the third day, at 33,000 to 40,000 tokens, hardly grew.
- The trials of the largest context are one conversation and one model, whose window is 1,000,000 tokens. They ran without Lervo's other hooks, and the instruction came without the names that Lervo counts. A model with a smaller window was not tried.
- The work of the days differs, so the fall from +641 to +340 is not shown to come from any change.

## What ADR-1095 no longer says

Five sentences left that decision to keep it within the size of a document. They still hold:

- Of the facts that had left a summary and did not stand in the transcript, those looked at were figures and paths of the replay itself.
- A start that gives up a guide section names the section and where to read it. The 22 sessions that got the guide at launch lose nothing.
- No list is kept of the forms in which a secret can stay in a name, because it would never be whole.
- The work of the day before the installation and of the day after it differs, too.
- What happens after hundreds of compactions is unknown, as said above.

The sixth, that nobody had read what the lines without a record's number are about, is answered above.

## Verification

- The counts and the trial were made with scripts outside the repository, on this host's transcripts, which are private. No test in the repository can show them.
- `pli_32662e48` counts the carried conversations again when there are four, with the size of the first request and the time to the first compaction.
