# ADR-1089: End a Claude turn when Claude Code says that it rests

Status: `accepted`
Decision date: 2026-12-29
Amends: [Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md) ("Provider memory", the environment of a hosted launch)
Related: [ADR-1076](1076-start-a-running-sessions-provider-again-when-its-settings-are-outdated.md) (a session's provider starts again between two turns), pli_0dfcc5e2, pli_5b89c93e

## Context

Lervo took a Claude turn as over at its `result` line. Another turn may follow at once: one for a message sent while the last text streamed, or one that Claude Code begins after a background command ends. Prompt hooks run for seconds before that turn's `init` line, and by default nothing on the stream says that it has begun.

Lervo saw a session at rest in those seconds. It could then start the session's provider again. A message the owner sent 0.3 seconds before a pause was dropped with the old process, and Lervo gave it again after 187 seconds.

## Decision

- **Claude Code says its state.** Hosted sessions start with [`CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS`](https://code.claude.com/docs/en/env-vars). Claude Code then writes `running` as it takes work up, before the prompt hooks, and `idle` once nothing waits. Lervo ends a turn at its `result` only when nothing follows. Otherwise the turn ends as the next one begins (`packages/adapter-claude/src/hosted-turn-rest.ts`).
- **Every turn has an end.** `idle` also comes after a prompt hook refused the message, which Claude Code never repeats. A stop asked for while an end waits is of the turn that follows; when none does, it is dropped.
- **After a new core.** A core that opens a session inside a turn has not heard its state yet. Until it does, a message that was written and not repeated holds the turn's end. Lervo counts messages and compares no words.

## Rejected

- **Comparing the words of each repeated message with those written.** It was built first. A message that a prompt hook refused, or one that Claude Code trimmed, left the session at work without an end (Orin, pli_5b89c93e).
- **Waiting for a state line only.** One run lost 3 of 4 messages, because a core that opened inside the turn had heard none.
- **Turning the state lines on in a running process.** Claude Code 2.1.358 refused `update_environment_variables` in both tries.

## Verification

`packages/adapter-claude/test/hosted-turn-rest.test.ts` replays lines that Claude Code 2.1.358 wrote. Each condition was removed once to see a named test fail.

The built CLI also ran on 2026-12-29 in a home of its own, with the session host of ADE 0.27.32, the repository's hooks, and `claude-haiku-5-5`. The test set old settings again before each pause of ADR-1076.

| Scene                                                    | Runs | Result                                                                           |
| -------------------------------------------------------- | ---- | -------------------------------------------------------------------------------- |
| The owner writes at the pause                            | 5    | 28 of 28 messages and 132 of 132 calls, none twice, 28 new starts                |
| A message that a prompt hook refuses, sent inside a turn | 1    | the next turn Lervo owed came after 46 seconds, once its 45-second wait was over |
| A message with a line break at its end                   | 2    | the same, after 43 and 45 seconds                                                |
| Plain turn                                               | 1    | 24 of 24 calls, 3 new starts                                                     |
| A subagent in the foreground                             | 1    | 24 of 24 calls, 2 new starts                                                     |
| Background work                                          | 1    | 46 of 46 calls, 1 new start, 1 pause without one                                 |
| Owner rules                                              | 1    | 18 of 18 calls, 3 new starts                                                     |

The installed app was not measured.

## Consequences

- A session that a release up to 0.109.0 started writes no state lines. There, a message that the owner's own prompt hook refuses, sent after the model's last step of a turn, holds that turn's end until something else begins a turn. It ends with the session's next start.
- The end of a turn that another one follows shows only as that one begins. The notice of a stop shows at once.
