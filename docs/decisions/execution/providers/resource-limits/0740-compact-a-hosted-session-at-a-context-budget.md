# ADR-0740: Compact a hosted session at a context budget

Status: `superseded`
Decision date: 2026-12-06
Superseded by: [ADR-1055](1055-leave-a-hosted-sessions-compaction-window-to-its-provider.md) (Lervo sets no window; the provider's recommended one applies)
Related: [ADR-0726](../../../knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (the working state restored after a compaction), [ADR-0728](../../../knowledge/store/0728-carry-the-owner-rules-for-every-reply-in-the-session-system-prompt.md) (the session-scoped files), pli_51e69b19

## Context

Every model call of a session sends the whole session again. A session that runs for hours therefore reads close to the model's window at every tool call, even for a short check.

The measurement below reads the `usage` of each assistant message in the provider transcripts under `~/.claude/projects`. A call's context is `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`. There were 29 sessions active in the hour to 09:54Z on 2026-12-06.

| Measure                                            | Value        |
| -------------------------------------------------- | ------------ |
| Calls                                              | 1,663        |
| Context read                                       | 656M tokens  |
| Per call, mean                                     | 394k         |
| Per call, the longest-running sessions             | 818k to 848k |
| A session's first call (resume block, rules, room) | 34k, p90 37k |
| Calls above 200k                                   | 73%          |

Yuna's 45-minute measurement from 09:00Z gave the same picture: 941M tokens, 380k per call, and some sessions at 800k to 890k per call.

Claude Code compacts a session on its own only near the model's window, which is 1M for these sessions. Since ADR-0726, a compaction no longer loses the agent's place. `PreCompact` writes the checkpoint, and `SessionStart` (`compact`) restores the agent's working state, its open work, and its lessons.

## Decision

**A hosted session carries at most a context budget into a call. Past it, the provider compacts the session, and the working state ADR-0726 restores carries the agent on.**

- **The budget.** It is `HOSTED_CONTEXT_BUDGET_TOKENS`, 200,000 tokens, in the adapter contract. A launch intent may name another with `contextBudget`.
- **Claude Code.** The adapter writes the budget as `autoCompactWindow` into the session-scoped `--settings` file that Lervo already writes for every hosted launch, a resume included. Claude Code resolves its compaction window from that setting, clamped to the model's window, and compacts at it less its summary buffer. Nothing else changes: the session ID, the transcript the ADE reads, and the user's own settings stay as they are.
- **Codex.** Hosted Codex sessions run in the terminal interface, with no hooks and no restored working state, so the adapter takes no budget yet. It gets one when it has both.
- **No AI call is added by Lervo.** The compaction is the provider's own, and the restored state is built from local reads, as ADR-0726 decided.

### Why compaction, not a fresh session

The request was to start a fresh session from the resume block once a session passes its size. Compaction does that work with less cost and less risk:

- **It keeps the conversation.** The ADE shows a conversation from its session's transcript, and a session keeps its ID across resumes. A fresh provider session would start a new transcript, and the conversation's history would vanish from the ADE until the ADE learned to join transcripts.
- **It carries more forward.** After a compaction, the agent has both the provider's own summary of the session and the state Lervo restores. A fresh session has only the latter.
- **It needs no new lifecycle.** A fresh session needs a new ID, launch record, hook binding, and session block mid-conversation, and a decision about when to swap. The compaction window is one setting, read by the provider at every call.

## Expected effect

The same hour, replayed with a budget. Each session's context grows by its own measured steps from call to call. At the budget it falls back to 34k, plus a 15k summary, plus the step, and the compaction call itself is counted.

| Budget | Context per call | Context read in the hour | Compactions |
| ------ | ---------------- | ------------------------ | ----------- |
| None   | 394k             | 656M                     | —           |
| 300k   | 160k             | 267M (41%)               | 342         |
| 200k   | 117k             | 194M (30%)               | 560         |
| 150k   | 101k             | 168M (26%)               | 840         |

200k is chosen, which cuts about 70% of context read. A lower budget saves little more and compacts half again as often. Each compaction is a provider call that writes a summary, and it shortens what the agent keeps word for word.

## Verification

- **Before merge.** Adapter tests show the setting in the session settings for a new session and for a resume, and that a launch can name another budget.
- **Before install.** The budget is set the same way by hand (`/autocompact` or `CLAUDE_CODE_AUTO_COMPACT_WINDOW`) on a running session, to confirm that it compacts near 200k and that the next turn continues its step.
- **One hour after install.** The measurement above is run again: per-call context and total context are down. The resume probes of [agent memory performance](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md) pass for sessions compacted at the budget, with no step lost.

## Consequences

- A long session compacts every few hours instead of almost never. The ADE already shows a compaction as the session's own record (`context_compacted`).
- What the agent keeps word for word shrinks to the budget. ADR-0726's restored state, lessons, and work records carry what must not be lost.
- A budget that proves too small or too large is changed in one constant, or per launch.
