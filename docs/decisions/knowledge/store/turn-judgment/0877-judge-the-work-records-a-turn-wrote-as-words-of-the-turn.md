# ADR-0877: Judge the work records a turn wrote as words of the turn

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0738](0738-judge-each-turn-against-the-owner-rules-in-force-and-send-violations-back.md), [ADR-0854](0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md)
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
- How many breaks are missed and how many are named wrongly is counted over one day on the installed build.
