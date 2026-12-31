# ADR-1073: Ask a compaction to say each thing once

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0726](../../../knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (what `PreCompact` does)
Amended by: [ADR-1095](1095-ask-a-compaction-for-the-state-of-the-work-and-an-index.md) (the text: the state of the work and an index)
Related: [ADR-1055](1055-leave-a-hosted-sessions-compaction-window-to-its-provider.md) (when a session compacts), [ADR-0728](../../../knowledge/store/0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) and [ADR-0919](../../../knowledge/store/delivery-evidence/0919-answer-a-session-start-with-whole-sections-within-the-providers-limit.md) (what a start gives back), pli_56e6448c

## Context

After a compaction, the provider writes most of the first request into its cache anew. The 807 first requests of 22 hosted Claude sessions on the owner's Mac after 2026-12-28T03:20Z read 22,079 tokens from the cache and wrote 58,809 on average.

- **The summary is the largest part.** It is about 19,800 of those tokens. It is also the only part the model writes, so it is paid for twice: once as output, and once as a cache write. With output at 5 and a one-hour cache write at 2 for each input token, a summary costs about 139,000 units, and everything else written costs about 78,000.
- **More than half of it is copied.** About 11,100 of its tokens stood word for word in the first request after the session's previous compaction.
- **Some of it is given back anyway.** The start that follows a compaction restores the owner's rules, the agent's instructions, the team, and the agent's open work. The summary's author is not told this.
- **An agent waits while it is written.** The median compaction took 99 to 179 seconds, by hour of that day.

`PreCompact` wrote the session's checkpoint and answered nothing. Claude Code 2.1.358 adds what that hook prints to its own instructions for the summary. Runs showed this in a compaction asked for with `/compact` and in one that Claude Code started itself.

## Decision

**`PreCompact` answers an agent's session with an instruction for the summary: what Lervo gives back, and to say each thing once and in fewer words, never by leaving out something later work may need.**

- **Fewer words, not fewer facts.** The instruction asks for notes instead of sentences and for each fact in one section. It names what must stay exact: IDs, commits, paths, commands that worked, measured numbers, limits, waits, promises, and the user's words that still guide the work.
- **Only for an agent's session.** Its launch record names the agent, and its starts give back what the instruction says they do. The owner's own terminal, a subagent, and a session whose record does not read get no instruction, so they compact as before.
- **A declared capability.** `KnowledgeDeliveryReading.compactionTakesInstruction` says whether the provider takes the answer. It is true for Claude and false for Codex, whose sessions run no such hook.
- **Never a reason to hold a compaction.** The checkpoint is written as before. When the agent is not read within the checkpoint's own time limit, the hook answers nothing.
- **Nothing Lervo delivers changes.** The rules, the lessons, and the restored work that reach a session stay as they are.

The text is `COMPACTION_INSTRUCTION` in `apps/cli/src/compaction-instruction.ts`.

## How the text was chosen

20 recorded sessions, from two projects, were cut just before a compaction of 2026-12-28 and compacted again by Claude Code 2.1.358, one compaction for each session and text. Two measures say what a summary lost:

- **Facts used.** The IDs, commits, paths, flags, and numbers that the real session went on to use after that compaction, could have had only from its summary, and had seen before it: 360 in all. The interval is a 95% bootstrap over sessions.
- **Blind comparison.** Another model call read both summaries without knowing which was which. It listed what a later step needs that stands in only one of them.

| Text                              | Summary tokens | Seconds | Facts held  | Difference (95%)       | Missing, major and minor | Missing without an instruction |
| --------------------------------- | -------------- | ------- | ----------- | ---------------------- | ------------------------ | ------------------------------ |
| None                              | 15,941         | 117     | 236 (65.6%) |                        |                          |                                |
| Say each thing once               | 13,310         | 105     | 230 (63.9%) | -1.7% (-3.9% to +0.8%) | 2 and 79                 | 11 and 89                      |
| The same, and copy no old text    | 10,182         | 83      | 223 (61.9%) | -3.6% (-7.5% to +0.3%) | 2 and 107                | 4 and 88                       |
| **Say each thing once, as notes** | 13,227         | 106     | 231 (64.2%) | -1.4% (-3.9% to +1.1%) | 3 and 64                 | 3 and 116                      |

The last text is chosen. An earlier text asked to leave out what a file or a record already says. After 7 sessions it had cut 28% of the tokens and held 5.7% fewer of the facts (-10.3% to -1.7%), so it was dropped.

Limits: one run for each session and text, on one provider version. Of the 20 sessions 19 compacted near 170,000 tokens. Of 272 compactions that day from 10:00 UTC, 26 came past 250,000, up to about 375,000, and that size is hardly measured. The review compacted the same sessions a second time, from each text's own first summary: 231 and 229 of 380 later facts were held, a difference of −0.5 points (95% −3.4 to +2.9). The differences between two runs of the same text were not measured. The blind comparison is a model's judgment, and its count for the same summaries moved between 3 and 11 major items.

## Installed days

Counted on 2026-12-30 over 2,005 compactions of hosted sessions, with the facts used defined as above and a 95% interval over conversations. 62 compactions in 12 conversations of a reviewer's test repository, all on 12-28, are left out. The size is the session's context when it compacts.

| When                                          | Up to 250,000 tokens: compactions, facts held | Past 250,000: compactions, facts held |
| --------------------------------------------- | --------------------------------------------- | ------------------------------------- |
| No instruction (12-27T20:00Z to 12-28T18:30Z) | 1,016, 74.8% (70.4 to 77.8)                   | 28, 55.3% (41.5 to 65.0)              |
| This decision's text (to 12-29T04:47Z)        | 222, 80.8% (77.9 to 84.4)                     | 88, 62.1% (57.3 to 65.8)              |
| ADR-1095's text, 24 hours                     | 0                                             | 479, 64.4% (58.6 to 68.6)             |

- **The instruction stays.** Within one size, this text held 6.0 points more than none (+1.9 to +11.7) up to 250,000 tokens and 6.8 more (-4.1 to +21.0) past it. So no loss is seen in either size. Past 250,000 tokens the time without an instruction has only 28 compactions in 7 conversations, too few to show a gain.
- **Both sizes together went the other way.** 12-28 held 73.3%, and 12-29, the first whole UTC day, 65.0%: 8.2 points fewer (-14.8 to -0.7). As the condition below was first written, that takes the instruction back. It is not taken back, because compactions past 250,000 tokens rose from 6% to 86% between the two days (ADR-1055), and those held fewer facts before the instruction too. In the 14 conversations that compacted both without an instruction and in the 24 hours of ADR-1095's text, the difference is -2.4 points (-5.5 to +1.0).
- **The larger size may itself lose facts.** 13 conversations went from the smaller size without an instruction to the larger one with this text, and held 8.0 points fewer (-9.8 to -4.7). The time and the text changed with the size, so this does not prove it.
- **Sizes and time**, 12-28 beside 12-29, all compactions: the first request wrote 63,328 (57,031 to 68,175) and 61,754 (55,165 to 67,147) tokens; the summary, estimated from its text, had 21,901 (17,127 to 26,119) and 19,212 (14,043 to 23,393); a compaction took 165 (127 to 196) and 152 (111 to 186) seconds.
- **Within one size the summaries are not shorter.** With this text they had 29,673 tokens (23,524 to 36,966) against 20,603 (17,126 to 24,154) without, up to 250,000 and in only 5 conversations, and 14,385 (9,773 to 18,865) against 9,933 (6,574 to 13,110) past it. The replay above had shown fewer tokens for the same context. Why the installed hours differ is not known: the conversations were at other points of their work.
- **Limits.** Sessions were observed, not assigned. A lost fact that no agent used later is not counted. What the start gave back is left out; counted with it, for the 1,093 compactions whose transcripts were still whole, each share moves by 0.1 to 1.0 points. No whole UTC day ran on this text alone, because ADR-1095 replaced it after 10 hours and 17 minutes.

## Rejected alternatives

- **The shorter text.** It would save twice as much, but it lost more facts on both measures.
- **Carry the rules for written files in the system prompt.** They are about 5,700 tokens at a start, and 3,900 of them come back unchanged. The move would save about 1% of a day's cost. The replay in ADR-0728 showed this for the language rule, in a small sample: held only in the system prompt it did not change what an agent wrote, and near the action it did.
- **Carry the team and the other fixed lines in the system prompt.** They are about 750 tokens a start. A changed system prompt makes each session write its whole conversation into the cache again, about 110,000 tokens, so the move would take about 6 days to pay for itself, and again each time the team changes.
- **A five-minute cache.** On 804 calls of sessions that already compact at the provider's window, it would lower the cost by 3.5%. The first answer after a longer rest would be slower.

## Verification

- `apps/cli/test/compaction-instruction.test.ts` covers the decision by provider and by what the launch records say, the answer beside the checkpoint, and the empty answer for the owner's session, a subagent, and records that do not read.
- The adapters' `knowledge-reading.test.ts` hold the declared capability.
- **After install**, over the first whole UTC day of the release that holds this, beside 2026-12-28: tokens written by the first request after a compaction, summary tokens, and `durationMs`, each with its count and split by whether the session compacts past 250,000 tokens, since ADR-1055 changes that at the same time.
- **When it is taken back.** The share of facts used that the summary held is counted in the same way for both days and compared within the same conversations, or within one size when too few conversations have both. When the two differ, the same conversations decide, because their work differs less. If the 95% interval of that difference lies wholly below zero, the instruction is removed. The first text of this condition did not say so, and a change in the mix of sizes met it; it was made exact on 2026-12-31, after the count above. A day that cannot be read is unknown, and the next whole day replaces it.
