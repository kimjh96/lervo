# ADR-0877: Judge the work records a turn wrote as words of the turn

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
Amended by: [ADR-1133](../delivery-evidence/1133-check-a-suspected-break-in-the-turn-it-stands-in.md) (for an ended turn that can be read whole, the check reads the record in its turn, not that record alone; the line check of a running turn is as before)
Related: [ADR-0808](../0808-stop-reading-command-text-in-owner-rule-denials.md), [ADR-0747](../../../coordination/work-records/0747-hold-a-turn-whose-last-message-promises-work-no-record-covers.md), [ADR-0845](0845-answer-a-served-stop-once-no-earlier-turn-is-left-to-hold.md), pli_2b6fa843cb1eb1320b60ed73, pli_4df4e079d1427540d07776ac

## Context

On 2026-12-22 at 03:15:49Z an agent gave out three pieces of work in one command. One of them narrowed a general problem, build output that grows without a bound, to Rust alone. The root-cause rule (`rule_5a3a21b0d1523f57de058652`) had reached the agent whole. No judgment recorded a break.

The cause is in what the judge was given:

- The command is 1,268 characters. An action is cut at 300, and the word "Rust" first appears at 1,026.
- The line check at a tool call sent no work record at all.
- The judgment at `Stop` sent the open work records, but a break could name only a message or an action, so what a record said could not be sent back.

A title and a done-when are where an agent decides what is to be done and how far it reaches. They are its own words, and nothing judged them.

## Decision

1. **The records a stretch wrote are evidence, whole.** The judge receives the title and done-when of every work record the agent made in the stretch it judges, uncut. A break can name a `record`, its position, and a quote from its title or done-when. The independent check reads that one record.
2. **They come from the work ledger, never from the command.** The ledger keeps who made each record (`writtenBy`) from the change that made it, because a hand-over or an agent that is gone moves the requester: of 4,351 records agents asked for, 58 had their requester changed later. It also says when, and the transcript's own line times say which stretch that was. No command text is parsed. A record Lervo made in the agent's name is left out, because its words are not the agent's.
3. **Stretches share no record and leave none out.** A stretch covers the time after the last line before it, up to its own last line. A turn whose earliest lines are too long to read still covers the records made in them. A record's place is the line it came after, so the line check and the judgment at `Stop` name the same place and one break goes back once.
4. **No judgment call is added per tool call.** The records go with the words the line check already judges. A stretch with no message is judged only when the agent made a record in it, so what is added is at most one judgment for each such stretch and the independent check of a break that was named. A stretch with neither makes no call.
5. **A record is not a message of the conversation.** The judge is told so, as it is for an action. A rule about the conversation's language does not cover a record.
6. **Records that cannot be read are never read as none.** The ledger, the session's agent, and the transcript lines before the stretch can each fail to be read. The line check still judges the words and counts the stretch as unchecked, with or without a message in it. A judgment at `Stop` is left unchecked with `work_unreadable`, and the resident judges the turn again.

An adapter offers the time of a transcript line through the optional `lineTime`. A provider without it, Codex today, is judged without records.

## Measured before release

These runs used a copy of the real store and the real judge. They are not evidence from an installed build.

| What was judged                                                       | Result                                          |
| --------------------------------------------------------------------- | ----------------------------------------------- |
| Four made-up records that say they patch, hide, or narrow, twice each | 8 of 8 sent back                                |
| 36 records agents wrote since 2026-12-20, one run each                | 1 named as a break, 0 unchecked                 |
| The same sample before item 5                                         | 21 named, all by the conversation language rule |
| The 03:15Z record with its turn's words                               | 0 of 8 named                                    |
| The 03:15Z record alone, before item 5                                | 0 of 6 named                                    |

Reading the records from a store of 4,366 took 7.1 ms at the median and 42.7 ms at p95 over 19 reads, opening the store included. The first read after the fold's code changes folds the whole ledger, which took 7.2 s here. A read is given 5 s. So after an upgrade the hook's server needs two reads to finish that fold once, and the stretch the first one was for counts as unchecked.

## Consequences

- **The record that raised this would still pass.** Nothing in it, or in its turn's words, says that other languages have the same problem, so its words do not show that it is too narrow. A judge of words finds a narrowing that the words show. One that takes knowledge of the product to see stays with the reviewer.
- A break goes back in its own turn only when tool calls follow the record: one starts the check and a later one carries the break back. Of 381 assigning calls since 2026-12-20, at most 269 had two or more later steps with a tool call in the same turn, 68 had one, and 44 had none. The rest go back at the first tool call of the next turn, because a served `Stop` answers before its judgment ends (ADR-0845).
- How many breaks are missed and how many are named wrongly is counted over one day on the installed build. The records were first read there after the correction below.

## Corrected on 2026-12-30: the records are the repository's

From the release of this decision until this correction, a session in a linked worktree was judged without the records it wrote. Both hooks, the line check and the judgment at `Stop`, opened the store of the worktree the session works in. Work records stand only in the repository's own store. Opening made an empty one in the worktree, so the read ended well and said that no record was written, and item 6 never applied. The turns the resident judges again were read from the right store.

- **What was missed.** Of the turns of Claude sessions that ended on 2026-12-28 and 2026-12-29 in `lervo` and `axli`, 1,614 were judged and still have a transcript. In 757 of them the agent had written records, 1,612 in all. For 449 other turns no transcript is left, so their records are not counted. None of the 1,120 breaks the two projects keep since 2026-12-23 names a work record.
- **The fix.** Both hooks read the records from the evidence root, and only the paths of an action are still read against the worktree. A hook no longer makes a store in a worktree this way. Stores already made are left, because some hold events of other commands.
- **What it changes, replayed.** 60 of the 757 turns, drawn at random, were judged twice by the installed judge's model on their whole words, without and with their 100 records. Rules and the independent check were the same, and open work was left out of both.

| 60 turns                            | Without records | With records    |
| ----------------------------------- | --------------- | --------------- |
| Breaks in messages or actions       | 5               | 3               |
| Breaks in records                   | none shown      | 2               |
| Calls                               | 80              | 86              |
| Input and output tokens             | 984,697         | 1,043,659 (+6%) |
| First judgment, p50 and p95         | 15.4 s, 32.6 s  | 17.8 s, 30.9 s  |
| Turns left unchecked, answer unread | 0               | 1               |

One run each: two runs of the same turn also differ, so the difference in messages and actions says nothing. An agent who did not write this fix read the two breaks in records and found neither to be one: both records hand work to a colleague. The calls ran five at a time, so their times are not those of an installed hook. The line check was not replayed.

## An installed day

CLI 0.111.8 holds the fix. It was in every repository by 2026-12-31T05:13:52Z. The 24 hours from 05:14Z, in `lervo` and `axli`:

| What was counted                                   | `lervo` | `axli` | Both  |
| -------------------------------------------------- | ------- | ------ | ----- |
| Turns at their end                                 | 589     | 1,187  | 1,776 |
| Of them left unchecked                             | 7       | 31     | 38    |
| Work records agents made                           | 593     | 1,454  | 2,047 |
| Breaks confirmed at a turn's end                   | 89      | 214    | 303   |
| Of them in a record                                | 2       | 5      | 7     |
| Judgments of the line check                        | 3,850   | 4,664  | 8,514 |
| Of them for a stretch with a record and no message | 287     | 436    | 723   |

- **Seven breaks in records, where the week before the fix had none.** Nari, who wrote neither the fix nor the records, read six of them; the transcript of the seventh was gone. Five are real: three against a rule on when a change lands, and two that ask the owner what the agent was told to decide. The sixth is uncertain and read as no break. It gives out the finding of a cause, and was held to a rule that asks for the cause before work is given out.
- **The same mistake three times.** The two replayed breaks and this one are records that give work out. `pli_dd581863ab5b1af7417fe7aa` holds the cause.
- **What the stretches without a message cost.** Of the 8,065 judgments whose stretch could be read, they are 9%, with 9% of the tokens read and written. In 625 of the 723 the command that made the record was found in the transcript; in 98 it was not. The other 449 judgments could not be tied to their stretch, so the 723 is the least it can be.
- **Not read:** whether the line check's own breaks in records are real. The seven are those a turn's end kept.
