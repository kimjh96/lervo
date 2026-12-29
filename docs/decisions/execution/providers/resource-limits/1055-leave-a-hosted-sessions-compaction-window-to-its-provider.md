# ADR-1055: Leave a hosted session's compaction window to its provider

Status: `accepted`
Decision date: 2026-12-28
Supersedes: [ADR-0740](0740-compact-a-hosted-session-at-a-context-budget.md) (a fixed context budget of 200,000 tokens)
Amends: [ADR-0821](0821-start-a-resting-agents-next-session-fresh-past-a-transcript-bound.md) (what bounds a session's context), [Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md) (what the session settings carry)
Related: [ADR-0726](../../../knowledge/store/0726-let-each-agent-keep-what-it-learned-at-the-moment-it-learned-it.md) (the working state restored after a compaction), pli_e56ec9d4

## Context

ADR-0740 wrote `autoCompactWindow: 200000` into every hosted Claude Code session. It was chosen on 2026-12-06, when Claude Code compacted only near the 1M window and an hour of calls carried 394k tokens each. It assumed that a session starts again at about 49k after a compaction.

Both facts have changed.

- **Claude Code now has a window of its own.** With no window set, Claude Code 2.1.358 uses 400k for a model with a 1M window. `claude -p "/context"` showed a 200k window with `autoCompactWindow: 200000` in its `--settings` file and a 400k window without it. Both keep a 33k buffer, so a compaction starts near 167k and near 367k.
- **A session starts larger.** The median first call after a compaction carried 66k tokens on 2026-12-26 and 87k on 2026-12-27. On the second day, half of the room below the trigger was gone before any work began.

The transcripts of the hosted sessions of the `lervo` project on the owner's Mac give these measures. The other projects are not in the table; `axli`, the largest, had 919 compactions in 11,218 calls on 2026-12-26 and 1,344 in 13,710 on 2026-12-27. All of this was counted by 2026-12-28; some transcripts have since gone, so a later count is lower. A call's context is `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`. The time a compaction takes is Claude Code's own `durationMs`.

| Measure                                  | 2026-12-26 (24 h)  | 2026-12-27 (to 23:20Z) |
| ---------------------------------------- | ------------------ | ---------------------- |
| Sessions, calls                          | 9, 5,033           | 12, 10,345             |
| Compactions                              | 329 (13.7 an hour) | 826 (35.4 an hour)     |
| Calls per compaction                     | 15.3               | 12.5                   |
| Context when a compaction starts, median | 168k               | 169k                   |
| First call after a compaction, median    | 66k                | 87k                    |
| Context per call, mean                   | 118k               | 125k                   |
| Total context                            | 593M               | 1,293M                 |
| Time in compactions, all agents          | 7.6 h              | 19.4 h                 |

Why the start grew is separate work (pli_acda1cfe). The growth only made the other problem visible: Lervo kept its own copy of a number that the provider tunes for each model.

## Decision

**Lervo sets no compaction window. A hosted session compacts where its provider recommends, or where the user has set it.**

- **Claude Code.** The session settings Lervo writes hold hooks and nothing else. `autoCompactWindow` is absent, so Claude Code resolves its automatic window for the model, or the window the user chose in their own settings.
- **No replacement value.** `HOSTED_CONTEXT_BUDGET_TOKENS` and the launch intent's `contextBudget` are removed. No caller ever passed another budget.
- **Codex.** Nothing changes. Lervo never set a window there.
- **What a compaction restores stays.** `PreCompact` writes the checkpoint and `SessionStart` restores the working state, the rules, and the lessons as before. This decision changes no selection of rules, lessons, or knowledge.

A larger fixed value, such as 300k, was considered and rejected. It would be a second copy that goes stale the same way.

## Expected effect

The same calls, replayed. Each session grows by its own measured steps and falls back to that day's median start when it passes the trigger.

| Trigger                     | Compactions, 12-26 | Context per call | Total  | Compactions, 12-27 | Context per call | Total  |
| --------------------------- | ------------------ | ---------------- | ------ | ------------------ | ---------------- | ------ |
| 168k (fixed 200k, replayed) | 281                | 124k             | 623M   | 729                | 136k             | 1,412M |
| 367k (Claude Code's 400k)   | 97                 | 217k             | 1,094M | 218                | 231k             | 2,389M |
| 967k (compaction at 1M)     | 29                 | 498k             | 2,506M | 65                 | 518k             | 5,363M |

Compactions fall by about two thirds, and the time agents spend in them should fall with them. Each call carries 1.7 to 1.8 times the context, most of it read from the provider's cache. That is the price, and it is accepted: an agent that compacts every 12 calls spends its time summarizing and starting over. The replay counts what the calls carry and not what they are billed.

## Verification

- **Before merge.** An adapter test holds the session settings to hooks alone, for a new session and for a resume. The `/context` comparison above ran on the installed Claude Code with two settings files that differ only in the window.
- **After install.** Measured the same way for the `lervo` project, once over the 24 hours after CLI 0.108.1 was installed and once over the end of that day, when every session had the new window:

| Measure                                  | 2026-12-28T10:05Z to 12-29T10:05Z | 2026-12-29T03:20Z to 10:05Z |
| ---------------------------------------- | --------------------------------- | --------------------------- |
| Sessions, calls                          | 31, 9,679                         | 24, 3,013                   |
| Compactions                              | 285 (11.9 an hour)                | 64 (9.5 an hour)            |
| Calls per compaction                     | 34.0                              | 47.1                        |
| Context when a compaction starts, median | 364k                              | 368k (359k to 379k)         |
| First call after a compaction, median    | 85k                               | 88k                         |
| Context per call, mean                   | 216k                              | 236k                        |
| Total context                            | 2,094M                            | 710M                        |
| Time in compactions, all agents          | 9.2 h                             | 1.8 h                       |

In the 24 hours, 124 of the 285 compactions started below 200k. The last was at 2026-12-29T03:20Z, and none started between 200k and 330k. They came from sessions that still ran with the old window: 4 of the 16 sessions that compacted changed once to the new one, and none changed back. That is what [ADR-1076](1076-start-a-running-sessions-provider-again-when-its-settings-are-outdated.md) has since repaired. In `axli`, 652 of 767 were such, the last at 03:02Z. The second column is therefore the one that describes this decision. A call there carries 1.9 times the context of 2026-12-27, a little more than the replay said, and a compaction comes after 47 calls instead of 12.5.

- **Rules.** At the end of each turn Lervo records the rules the turn's work needed and the ones it did not hold. A needed rule was missing in 91 of 409 turns on 2026-12-27, and in 39 of 578 in the 24 hours. A turn held 18.3 needed rules on average, up from 15.7, and a delivery carried 1.6 lessons, as before. Other changes to delivery were installed in the same days, so this is not an effect of the window. Whether agents break a rule they hold more often in a longer context is not measured.

## Consequences

- The window follows Claude Code's updates. When Anthropic retunes it, hosted sessions follow without a Lervo release, and the numbers above stop describing them.
- The settings file is written at a launch. A session takes the new window when its provider starts again, as it does for a rested agent's next turn. Sessions that never rested kept the old window, so since [ADR-1076](1076-start-a-running-sessions-provider-again-when-its-settings-are-outdated.md) their provider starts again before their next turn.
- The user's own `autoCompactWindow` now reaches hosted sessions. Before, the session settings hid it.
- The recommended window comes from Anthropic's servers after a start. In a trial without a saved one, a new process had 1M at 3.6 seconds and 400k from 6.5 seconds. What a session does that never receives it is not tested; it could compact only near 1M, as could one on a Claude Code before 2.1.334. That was the state ADR-0740 repaired.
- Claude Code can also compact a conversation that sits idle. Its documentation names the interactive terminal, VS Code, and the desktop app, and not the `--print` stream that Lervo runs. In the installed day no compaction started between 200k and 330k, so none was seen in hosted sessions.
