# ADR-1095: Ask a compaction for the state of the work and an index

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1073](1073-ask-a-compaction-to-say-each-thing-once.md) (the text of the instruction), [ADR-0726](../../../knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (what `PreCompact` keeps and what the next start gives back)
Amended by: [ADR-1201](1201-leave-a-summarys-growth-to-the-open-work-it-carries.md) (summaries still grow; the fix stops, and another condition starts one)
Related: [ADR-0542](../../grounding/0542-observe-native-skill-use-instead-of-repeating-skill-disclosure.md) (hooks read no transcript), [ADR-0919](../../../knowledge/store/delivery-evidence/0919-answer-a-session-start-with-whole-sections-within-the-providers-limit.md) (sections of a start), pli_3bb534f1

## Context

The provider writes each summary from the one before. Nothing in its instructions, or in ADR-1073's, gives an old item a way out, so a conversation that compacts for days carries everything it ever noted. One summary of the axli project had grown from 14,000 to 119,000 characters.

- **Old facts pile up.** Four long axli conversations since 2026-12-27 carried 586,840 facts (IDs, commits, paths, flags, and numbers) from one summary to the next. 280,259 of them (48%) had not been touched for more than 10 compactions.
- **They are rarely used again.** The next stretch of work used 23.69% of the facts touched in the last one, 2.35% of those untouched for 6 to 10 compactions, and 0.29% of those untouched for more than 50.
- **They cost time and context.** By summary length, the median compaction took 40 seconds below 20,000 characters (223 compactions) and 328 seconds from 90,000 characters on (121).

## Decision

**`PreCompact` asks an agent's session for two things: the state of the work as it stands now, and a bounded index of names for the rest. Lervo keeps the names a session used itself, and gives them to the compaction and to the start after it.**

- **Each old item is decided again.** The summary's author goes through the earlier summary item by item: keep it exact, move it to the index, or drop it because a newer one replaced it.
- **What binds never leaves for its age.** The user's words that still guide the work, open promises and waits, and limits and prohibitions that still hold stay in full. They leave only when they were answered, done, or withdrawn.
- **The index is bounded.** It holds about 300 names, latest used first, with a few words each. The longest unused go first. This bound, not a cut in characters, is what stops old facts from piling up.
- **A name is a record ID, a commit, a numbered pull request, or a file with a folder and an extension, in any script.** An address (`scheme://`) is passed over whole, because it may hold a password or a token. A file at the root such as `AGENTS.md`, a file without an extension, and a branch are not counted, because their form does not tell them from other words.
- **Lervo counts the names.** At each compaction, `lervo terminal checkpoint --names` adds the names the agent wrote since the last one to a private file of the session. No AI reads anything there. The instruction carries the latest ones that fit in the provider's answer, and the author puts those it left out into the index.
- **The start gives the latest names back.** The author still leaves out some names it has just used. The start after a compaction therefore lists the latest, up to 2,000 characters. It is its own section, given up before the team when a start is too long.
- **Who gets it stays as in ADR-1073.** Only an agent's session does, only from a provider that declares it, and never at the price of holding a compaction.

What leaves the index is not lost. The transcript keeps every earlier summary, and the provider names its path after each summary.

The text is `COMPACTION_INSTRUCTION` in `apps/cli/src/compaction-instruction.ts`. [Agent memory capture](../../../../specifications/knowledge/knowledge-store/agent-memory-capture.md) defines the state file.

## How it was chosen

Six recorded conversations were compacted again by Claude Code 2.1.358, step after step, each step from the candidate's own last summary. "Facts held" counts the facts the real session went on to use in the next six stretches, could have had only from its summary, and that the candidate's summary holds. Every row covers the same 18 compactions, three for each conversation, and 907 facts. The intervals are a 95% bootstrap over compactions, against the installed text.

| Text                                               | Summary tokens | Seconds | Facts held | Difference (95%)       |
| -------------------------------------------------- | -------------- | ------- | ---------- | ---------------------- |
| ADR-1073, installed                                | 30,736         | 246     | 96.1%      |                        |
| State and index, with Lervo's names                | 20,775         | 177     | 93.4%      | -2.8% (-4.6% to -1.0%) |
| **The same, and the latest names after the start** | 20,775 + 725   | 177     | 95.7%      | -0.4% (-1.7% to +0.7%) |

- **Growth.** Each conversation was carried on for 7 to 11 compactions, 55 in all. From the first to the last, the mean summary went from 20,575 to 22,218 tokens and the mean time from 175 to 179 seconds. The real ones were at 29,942 tokens and 239 seconds at the end. The facts untouched for more than 15 compactions did not pile up: 199 for each summary at first, 192 at the end. What still grows is the state of open work. One conversation went from 16,098 to 20,102 tokens in 11 compactions, mostly in the notes on the files it was changing. The slope of the replayed summaries is +202 tokens for each compaction (95% -42 to +408), against -2 (-234 to +260) for the real ones over the same stretch, and three of the six grew by about 400 to 500.
- **What binds.** At the start of the replay the six summaries held 360 binding items: 69 of the user's words, 134 promises and waits, and 157 prohibitions. A blind reading of the last replayed summary and the real one found none that only the replayed one had lost.
- **Blind comparison.** On the last pair of each conversation, the replayed summary lacked 7 major and 60 minor items that the real one held. The real one lacked 9 major and 43 minor.
- **Finding again.** After 46 of those compactions, 1,992 facts had left a summary. 1,915 of them (96%) stand word for word in the session's transcript.

- **Room at the start.** The names take the place of the last guide sections where a start is already full. In 307 starts of the 10 sessions that get the guide there, the section on giving work to a teammate fits in 19 instead of 253.

Limits:

- A secret without `scheme://` before it can stay in a name when it has the form of a file: `user:password@host/x.git`, `token@host/x.git`, `host:password/x.txt`, or encoded text with a slash and a dot. The names are a private file on this host and come from the session's own transcript, which holds the same text.
- In text without spaces, a path whose first folder is not in ASCII cannot be told from the words before it, so a phrase such as `읽기/쓰기.Then` counts as a file, and a first folder that mixes scripts loses the part before its ASCII letters.
- One run for each text, on one provider version.
- The replay ends each stretch where the real session ended it. It does not show what an agent would do with the shorter summary.
- The replay gave the names of its own counter. The shipped one was compared with it on six compactions: it kept 96% to 98% of the replay's names, and lacked mostly paths over 160 characters.
- The effect of the names at the start is computed from the replayed summaries, not from new runs.
- The two binding and comparison readings are a model's judgment. For the same summaries the count of major items moved between 3 and 11.

## The first installed day

0.111.0 was installed on 2026-12-29 at 04:46:39Z. The 24 hours after it are set beside the 24 hours before it, over all agents' sessions of this host. Sizes are estimated from the text. Sessions in scratch folders, which only try Lervo out, are left out of the day before, where 21 of them held 88 compactions; the day after had none with a compaction.

| Measure                                         | Before            | After             |
| ----------------------------------------------- | ----------------- | ----------------- |
| Compactions, sessions                           | 942, 22           | 513, 34           |
| Median context when a compaction began, tokens  | 169,433           | 368,256           |
| Median summary, tokens                          | 23,260            | 17,998            |
| Mean time of a compaction, seconds              | 177               | 152               |
| Slope for each compaction, mean, tokens (95%)   | -104 (-294 to 58) | +641 (529 to 775) |
| Share of the day's cost that the summaries take | 23.7%             | 11.5%             |

- **Summaries still grow.** The slope is the mean over conversations. It covers sessions with at least three compactions, 16 before and 29 after. In the 19 sessions with at least nine, the first, second, and last third grew by 851, 448, and 342 tokens for each compaction. Growth slows and does not end. Without the user's messages it is still +593.
- **Which part grows (ADR-1201).** The index grew by 452 tokens for each compaction in the first third, by 46 in the second, and by 58 in the last. The rest, without the user's messages, grew by 368, 386, and 222. Sorted by line, lines that name an open work record grew by 163 tokens for each compaction, lines that name only ended ones by 28, and lines without a record's number by 281.
- **Limits.** Lervo stopped setting a compaction window of 200,000 tokens in CLI 0.108.1, installed on 2026-12-28 ([ADR-1055](1055-leave-a-hosted-sessions-compaction-window-to-its-provider.md)), and sessions that kept the old window compacted under it until 2026-12-29T03:20Z. Of the 942 compactions of the day before, 810 began below 200,000 tokens, and none of the 513 after. So the rarer compactions come from that change first, and the other rows compare sessions of two windows, as the table of what binds may. How much of the fall in cost comes from this decision is unknown.

**What binds is lost less often, so the decision stays.** In 12 sessions, the items that bound the agent in one summary were looked for in the third summary after it, for the last four summaries before the installation and the last four of the installed day. A model listed and judged them, once each.

| Items missing three compactions later, or left as a name only | Before    | After    |
| ------------------------------------------------------------- | --------- | -------- |
| Words of the user or of a colleague that still guide work     | 9 of 87   | 1 of 92  |
| Promises and waits                                            | 14 of 166 | 5 of 191 |
| Prohibitions and limits                                       | 6 of 198  | 0 of 193 |

The one missing after it is a colleague's about the order of three pull requests. 18 of the 29 missing before are in two sessions.

**No loss of the facts used later is seen.** Past 250,000 tokens the summaries of this day held 64.4% of them (58.6 to 68.6, 479 compactions), against 62.1% (57.3 to 65.8, 88) with ADR-1073's text: +2.3 points (-4.5 to +8.7), and +2.8 (+0.4 to +6.4) in the 17 conversations that had both. Beside 12-28 as a whole it is 8.8 points fewer (-15.6 to -1.3), because nearly all compactions of that day were of the smaller size, which holds more. [ADR-1073](1073-ask-a-compaction-to-say-each-thing-once.md) has the table by size and its limits. What the start gave back adds 0.3 points here, counted where the transcripts were still whole.

**In the same conversations the summaries became longer.** Past 250,000 tokens, those 17 conversations had summaries 5,427 tokens longer (+3,961 to +6,600) with this text than with ADR-1073's. This text came later in each conversation, so whether it is the cause is not known (below).

A fix was to start again if, on the second day, the last third still grew in sessions with at least 20 compactions and growth took over 5% of the day.

## The second installed day

The 24 hours from 2026-12-30T04:46:39Z had 485 compactions in 42 conversations. More are missing: three transcripts were removed (ADR-0821) after their last count (`pli_a2d17da6c189613cf1173ace`).

| Measure (95%)                                       | First day         | Second day           |
| --------------------------------------------------- | ----------------- | -------------------- |
| Median summary, tokens                              | 17,998            | 17,737               |
| Slope for each compaction, mean over conversations  | +641 (530 to 775) | +441 (329 to 568)    |
| Slope for each compaction, pooled                   | +456 (390 to 527) | +307 (210 to 442)    |
| Slope for 100,000 tokens of work, mean              | +223 (183 to 272) | +151 (112 to 193)    |
| Last third, at least 20 compactions, mean           | +200 (74 to 313)  | +382 (273 to 493)    |
| Growth beyond the day's first summary, share of day | 3.95%             | 1.84%                |
| The same, beyond the first since the installation   | 3.95%             | 5.73% (4.20 to 7.16) |

- **The condition is met.** It did not name the summary that growth is counted from, and on the first day both readings gave 3.95%. The day's first summary sets growth back to zero each day, so the first since the installation counts. The interval includes 5%. The shares leave out 39 compactions of the removed transcripts. ADR-1201 says what came of it.
- **Summaries grow until the conversation is replaced.** 32 of 34 grew. ADR-0821 then starts a new one, whose first summary had a median of 5,029 tokens (8 conversations). The overall median stayed level: 22,145 in the 30 conversations of both days, 9,962 in the 12 new ones.
- **More work between compactions does not explain the slope.** The day before the installation had -27 (-103 to 42) for 100,000 tokens of work.
- **Summaries lengthen without a change of text.** In 24 conversations the second day's median was 6,719 tokens above the first's (5,397 to 8,155).
- **Not counted on this day:** what binds, and the facts used later.

## Rejected alternatives

- **Drop what is done.** It held 12.8 points fewer of the facts than the real summaries, because IDs and paths of finished work are used again.
- **Move out what the last stretch did not touch.** It held 4.4 points fewer than the installed text.
- **Never let a name disappear.** It held the most, 96.7%, but one of the six conversations did not shrink and went on growing, from 87,554 to 95,248 characters.
- **Cut the summary at a length.** It loses content by position, not by use.
- **Remove the instruction.** The provider's own text has no way out for old items either.

## Verification

- `apps/cli/test/session-names.test.ts` covers which words are names, their order and bounds, reading on from the last whole line, a shorter or damaged file, retention, and the detached command. `packages/adapter-claude/test/transcript-own-words.test.ts` covers which lines are the agent's own.
- `apps/cli/test/compaction-instruction.test.ts` covers the decision, the names within the provider's limit, and the empty answers. `apps/cli/test/session-resume.test.ts` covers the names after a compaction and their absence at any other start.
- **After install**, over the first whole UTC day of the release that holds this, beside the last whole day before it: summary tokens and `durationMs` by how many compactions the session already had, the slope of the tokens by that number, the share of facts used that the summary and the start held together, and the user's words that still bind and stood in the earlier summary but not in the new one, each with its count.
- **When it is taken back.** If the 95% interval of the difference in that share, within the same conversations, lies wholly below zero (within one size of context when too few conversations have both), or the new summaries lose binding words of the user more often than those of the day before, ADR-1073's text returns. A day that cannot be read is unknown, and the next whole day replaces it.
