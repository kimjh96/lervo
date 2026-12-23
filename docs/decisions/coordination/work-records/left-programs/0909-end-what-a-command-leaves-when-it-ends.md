# ADR-0909: End what a command leaves when the command ends

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0703](../0703-let-nothing-of-lervos-keep-a-finished-worktree.md) (decision 5: "A turn's end ends nothing")
Related: [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), [ADR-0730](../0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md)

## Context

On 2026-12-23 the owner's Mac (24 GB) slowed down. Eight test workers held about 28.8 GB. An agent had stopped its test run with `pkill` during a turn: the runner and its shell ended, and the workers it had started stayed, with the system's first process as their parent. Ending them by hand took free memory from 21% to 77%.

ADR-0703 ends what a provider started when its session ends. The agent's session went on, so nothing ended the workers. They could also not have been traced later: a worker writes over its process title, and `ps -E` then shows no environment for it, so nothing tied it to its provider.

## Decision

1. **A command's end is the end of the terminal it ran in.** When a command of a running provider ends, the session host sends SIGHUP once to each program the command left. A program that did not choose to outlive its terminal ends. It is not killed at that time; if it runs on, the diagnostics log names it, and it ends with its session.
2. **What a command left is told by where it stands, not by its name.** It is a program of this provider's run, no parent ties it to the provider any more, and the shell that led its kernel session is gone.
3. **What was meant to stay, stays.** A command that runs in the background keeps its shell, which the provider still holds. A daemon leads a kernel session of its own, and it stays after its session ends too. Lervo's own background programs carry their mark. None of them is told.
4. **A provider's run is named in its environment.** The session host starts each provider with `LERVO_SESSION_TAG=<session>:<start>`, and what it starts inherits the name. The session host reads environments from the system itself, which still holds them after a program changed its title.

## Alternatives rejected

- **A list of test runners or program names.** It misses the next tool and ends programs of the same name that belong elsewhere.
- **A limit on memory.** It ends work that needs the memory and leaves small programs behind.
- **SIGKILL at the command's end.** It takes from a program the choice `nohup` gives it, and any cleanup of its own.
- **Ending everything at the end of a turn.** Background work may run across turns.

## Consequences

- `nohup` keeps a program after its command only when the program leaves SIGHUP ignored. Node sets its own handling, so a `nohup node` ends. An agent that wants a program to go on uses its provider's background tasks or `lervo work wait --run`; the conversation's instructions say so.
- A daemon that starts itself through two forks may have no leader in its kernel session. It then looks like a leftover and gets the SIGHUP, which many daemons take as a request to read their settings again.
- On macOS, a program of Apple's own, such as `/bin/sleep`, hides its environment. It is told only when an earlier look saw it under the provider, or when it shares its kernel session with a program that can be read.
- A daemon whose tool was killed, such as a browser started detached, stays. The diagnostics log names its process number.
- Terminal (PTY) sessions are not covered; their terminal hangs up what it ran.
