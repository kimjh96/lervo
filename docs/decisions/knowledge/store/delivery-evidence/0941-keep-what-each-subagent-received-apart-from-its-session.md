# ADR-0941: Keep what each subagent received apart from its session

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0719](../0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (a session start's parts count for the session alone), [ADR-0728](../0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (the launch's rules count for the session alone), [ADR-0853](../0853-record-what-each-rule-delivery-carried-and-for-which-call.md) (a subagent's records name no `contextStartedAt`), [ADR-0936](../call-acts/0936-look-at-the-checkout-a-commit-runs-in.md) (a subagent no longer shares its session's record of delivered rules), [knowledge delivery](../../../../specifications/knowledge/knowledge-store/delivery.md#once-per-session)
Amended by: [ADR-0989](0989-empty-the-delivered-set-before-a-start-reads-anything-else.md) (a start writes the emptied set before it reads anything else), [ADR-1021](1021-say-which-context-of-a-session-a-delivery-went-to.md) (a delivery record names the subagent it went to), [ADR-1217](../../../operations/storage/file-events/1217-keep-a-sessions-delivery-state-and-send-backs-in-one-database-each.md) (a state is a row of one database, not a file)
Related: [ADR-0822](../0822-end-tool-answers-with-the-every-reply-rules-by-title.md), [ADR-0886](../call-acts/0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md), [ADR-0900](0900-settle-every-delivery-that-waits-to-be-observed.md), [ADR-0908](../call-acts/0908-check-a-file-against-the-rules-held-when-it-was-written.md), [ADR-0919](0919-answer-a-session-start-with-whole-sections-within-the-providers-limit.md), pli_4cd314aacd7c58b13c14ceeb

## Context

A subagent starts with a context of its own. Its hooks report the main session's ID, and the delivered set was keyed by that ID alone, so a rule the main context had received was never given to the subagent. Three paths in the code did this:

- The main context and all its subagents read and wrote one delivered set.
- The rules a launch carries in the system prompt, and those a session start's part handlers print, were marked as delivered for whichever context called next. A subagent does not receive the session's system prompt.
- A start after a subagent's compaction dropped the subagent's ID. It emptied the main context's set and gave the subagent the main context's restored work.

One day of transcripts, 2026-12-23T13:00Z to 2026-12-24T13:00Z, shows how often a subagent committed without a rule. One count is one `git commit` call and one owner rule whose scope covers a file it committed.

| `axli` subagent commits, by rule scope | In the context | Only the session had it | Neither |
| -------------------------------------- | -------------- | ----------------------- | ------- |
| Rules for editing                      | 64             | 157                     | 10      |
| Rules for a path                       | 40             | 144                     | 119     |
| Rules for every action                 | 0              | 483                     | 0       |

These are 21 commits by 8 subagents, and each of the 21 lacked at least one narrower rule that its session had. In the main context, 6 of 58 `axli` commits and 2 of 218 `lervo` commits lacked one in the same way. No `lervo` subagent committed that day. No commit was found for 47 `axli` subagent calls, 169 `axli` main calls, and 479 `lervo` main calls, so they are outside the count. Scopes are those of the day the count was made. Whether a missing rule led to a broken rule was not measured.

## Decision

### Each subagent has its own delivery state

The provider's hook input names the subagent that made the call. Lervo keeps that subagent's delivery state in its own file beside the session's, named by the session's key and the subagent's key. A context is given what its own state lacks, a commit is held by what its own context holds, and a look at the checkout belongs to the context that ran the command. The host keeps 256 files of each kind, so many short subagents never remove a session's own state.

A launch's rules and a start's parts count only for the main context. A subagent's call leaves that evidence for the main context's next call.

### A start inside a subagent answers for the subagent

A compaction inside a subagent empties only that subagent's state. The start answers with the repository's base lines and the knowledge that fits, and leaves the session's state, epoch, checkpoint, and turn as they are. A rule-part handler and a `PreCompact` inside a subagent answer nothing.

### The turn's end covers every context

`Stop` looks at what the main context and each subagent may have written, each against its own state, within the one 1.5-second limit there was before. The next prompt counts one unchecked write for each context that no `Stop` accounted for.

### What each context was shown is observed in its own transcript

A delivery made for a subagent waits on that subagent's transcript. A text found missing there leaves that subagent's state alone.

### A command or a Git hook does not claim to know the context

Their environment names the session and not the subagent. Each takes the reading that loses nothing:

- When a Git hook's check or a claim tells an agent about a changed rule, the session's state records it as told only if the session has had no subagent. Otherwise the text may have reached the subagent alone, so the main context still gets the change at its next tool call. The check's own answer does not depend on this record: an action stays held until the version is acknowledged (`apps/cli/src/knowledge-gate-check.ts`).
- A memory write is built on the version that any context of the session was given. This keeps "the version the session saw" as it was when all contexts shared one set, so a subagent's correction replaces the text it was given instead of standing beside it (`apps/cli/src/agent-memory-seen.ts`).

## Measured effect

The hook time was measured in process on 2026-12-24 at a load average of 16 to 19. It is not an installed figure.

| Hook                                       | Runs | p50      | p95      | max        |
| ------------------------------------------ | ---- | -------- | -------- | ---------- |
| Tool call, main context                    | 60   | 19.5 ms  | 70.9 ms  | not kept   |
| Tool call, subagent                        | 60   | 19.2 ms  | 55.0 ms  | not kept   |
| `Stop` part, no subagent                   | 30   | 1.4 ms   | 10.2 ms  | not kept   |
| `Stop` part, 8 subagents, none left writes | 30   | 3.2 ms   | 13.7 ms  | not kept   |
| `Stop` part, 8 subagents, all left writes  | 30   | 418.4 ms | 580.0 ms | 1,007.1 ms |
| `Stop` part, 64 subagents, 8 left writes   | 30   | 526.1 ms | 632.1 ms | 863.2 ms   |
| Prompt part, no subagent                   | 30   | 1.6 ms   | 6.7 ms   | not kept   |
| Prompt part, 8 subagents, all left writes  | 30   | 169.2 ms | 428.0 ms | not kept   |

A subagent now receives the rules for every action too: about 17,500 characters in `lervo` and 24,200 in `axli`, once per context and again after a compaction, over about 5 and 7 answers. Narrower rules add to that as the subagent's calls bring them. The first write of a subagent can be denied once for its rules. These are estimates from the rule texts; how many characters an installed subagent received is unknown.

## Criteria and denominators

Counted over one full day after install, by the same script, `lervo` and `axli` apart. Calls whose commit is not found stay unknown.

| Measure                                                         | Denominator                                         | Before                      | Target         |
| --------------------------------------------------------------- | --------------------------------------------------- | --------------------------- | -------------- |
| Subagent commits missing a narrower rule their session received | subagent commits matched to their files             | 21 of 21 (`axli`)           | 0              |
| The same, by rule                                               | subagent commits and narrower rules that cover them | 301 of 534 (`axli`)         | 0              |
| Main commits missing a rule only a subagent received            | main commits matched to their files                 | 6 of 58, 2 of 218 (at most) | 0              |
| Pre-tool hook time, p95                                         | tool calls                                          | reported at install         | 200 ms or less |

## Installed count

The day is 2026-12-26 (UTC), with CLI 0.106.1 to 0.106.4 installed. "At most" counts every rule the session's record held and the committing context did not.

The counts use the rule scopes saved on 2026-12-24 at 11:41 UTC, not those in force on the day. By the list of 2026-12-27, `lervo` had 2 more rules, 1 fewer, and 2 with another scope; `axli` had 8 more and 1 fewer. The added rules were delivered on the day. Counted again by the later list, `axli` stays at 0 of 130 (the same 2 at most), and `lervo` is 0 of 211. The other 64 `lervo` commits cannot be counted again, because a transcript they need is no longer on the disk; who removed it is unknown.

| Measure                                                         | `lervo`          | `axli`                     | Target         |
| --------------------------------------------------------------- | ---------------- | -------------------------- | -------------- |
| Subagent commits missing a narrower rule their session received | unknown (0 of 0) | unknown (0 of 0)           | 0              |
| The same, by rule                                               | unknown (0 of 0) | unknown (0 of 0)           | 0              |
| Main commits missing a rule only a subagent received            | 0 of 275         | 0 of 130 (2 at most)       | 0              |
| Main commit calls whose commit was not found (unknown)          | 681              | 534                        | none           |
| Main commit calls with more than one possible commit (unknown)  | 61               | 33                         | none           |
| Pre-tool hook time, p95, every project on the host              | 350 to 400 ms    | the same figure, not split | 200 ms or less |

- No subagent of either project ran a commit on this day, nor on 2026-12-25. Neither day shows that the 21 of 21 is gone.
- In the two `axli` main commits, no subagent of the session had received a missing rule in full. One session had no subagent, and the texts came with the commit call itself. The other had 31, and it lost the text at a compaction 4 minutes before the commit. Neither is the cause this decision removes.
- The calls whose commit was not found include calls that only name `git commit` in a text.
- 5 of 7 `lervo` subagents and 6 of 84 `axli` subagents that called a tool received an owner rule in full. Why 78 `axli` subagents received none is unknown.
- The hook time covers 79,932 `PreToolUse` hooks; 454 more hooks, of any kind, have no time. The target is missed by 150 to 200 ms. Which step takes the time is unknown; `pli_a7d83800` holds that work.

A probe stands in for the missing commits. On 2026-12-27, from 00:19 to 00:23 UTC on 0.106.4, two fresh subagents of a `lervo` session that already held the rules each wrote a file and committed it, one with the write tool and one through the shell. 0 of 2 commits missed a narrower rule the session held. By the scopes saved on 2026-12-24, all 44 commit and rule pairs were in the subagent's own context; by the list of 2026-12-27, all 86 were. Each first write was denied 4 times while the rules came in parts. A subagent told to try fewer times wrote nothing.

## Rejected alternatives

- **Give a subagent every rule at its start.** It would need `SubagentStart`, which Lervo does not register, and would send rules for paths the subagent never touches.
- **Copy the session's state to each new subagent.** The subagent's context does not hold those texts.
- **Leave it, and only count it.** All 21 subagent commits of the day were affected.

## Consequences

- The provider names the subagent when it compacts. In one run of Claude Code 2.1.354 on 2026-12-24, with one automatic compaction inside a subagent, `PreCompact`, `SessionStart` (`compact`), and `PostCompact` all carried the `agent_id` of that subagent's tool calls, with the main session's `session_id` and `transcript_path`. A compaction by hand, other versions, and Codex subagents are unknown. Where a compaction names no subagent, that subagent's state keeps rules its context lost, and the session's own state is emptied, as before.
- In a session that has had a subagent, a change a Git hook tells the main context can be told to it once more at its next tool call. The subagent's file stays after the subagent ends, so this lasts for the session.
- One context can replace a memory entry that only another context of its session was given. The knowledge store keeps the earlier version.
- A forked subagent inherits the main context, so it receives those rules once more.
- The rules for every reply reach a subagent by title only, because no prompt hook runs in it (ADR-0822).
- An acknowledgement still covers the session and its subagents together. A subagent's first call takes the version then in force as its baseline.
- Below event schema 34, `knowledge.delivery.recorded` names the session and not the subagent, so a reader cannot tell the contexts apart. From schema 34 it names the context ([ADR-1021](1021-say-which-context-of-a-session-a-delivery-went-to.md)).
- When another call of the same context looks while a command that writes and commits still runs, that look is used up. `pli_829b90a3` holds that work.

## Verification

- `apps/cli/test/terminal-subagent-delivery.test.ts`: what each context is given; the launch's and parts' evidence left for the session; a commit's look, in the session's own and another checkout, whichever context calls first; a text a subagent's transcript never showed; a start, a part, and a compaction inside a subagent; the end of a turn; and the files kept of each kind.
- The same file: a change a Git hook's check told, with and without a subagent in the session.
- `apps/cli/test/agent-memory-command.test.ts` and `apps/cli/test/work-learned.test.ts`: a write on a version the session, its subagent, or neither was given.
- `apps/cli/test/terminal-hook-input.test.ts`: which subagent a start or a compaction names.
- `apps/cli/test/terminal-rule-part-evidence.test.ts`: the parts beside a subagent's start.
- `packages/adapter-claude/test/knowledge-reading.test.ts`: a transcript path that is already the subagent's.
