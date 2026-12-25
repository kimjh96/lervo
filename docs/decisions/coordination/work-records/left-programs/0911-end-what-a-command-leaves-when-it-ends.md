# ADR-0911: End what a command leaves when the command ends

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0703](../0703-let-nothing-of-lervos-keep-a-finished-worktree.md) (decision 5: "A turn's end ends nothing")
Amended by: [ADR-0947](0947-ask-whose-a-program-is-of-the-providers-own-child.md) (whose a program is, and what the log says of it); [ADR-0948](0948-tell-only-the-first-of-a-line-of-left-programs.md) (decision 1: only the first of a line of programs is told); [ADR-0957](0957-end-what-a-command-left-without-the-runs-name.md) (decision 2: a program that names no run)
Related: [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), [ADR-0730](../0730-let-an-agent-hand-lervo-a-wait-that-outlives-its-session.md), [ADR-0956](0956-end-a-command-that-takes-half-of-the-computers-memory.md) (a bound on the memory of a command that still runs)

## Context

On 2026-12-23 the owner's Mac (24 GB) slowed down. Eight test workers held about 28.8 GB. An agent had stopped its test run with `pkill` during a turn: the runner and its shell ended, and the workers it had started stayed, with the system's first process as their parent. Ending them by hand took free memory from 21% to 77%.

ADR-0703 ends what a provider started when its session ends. The agent's session went on, so nothing ended the workers. They could also not have been traced later: a worker writes over its process title, and `ps -E` then shows no environment for it, so nothing tied it to its provider.

## Decision

1. **A command's end is the end of the terminal it ran in.** When a command of a running provider ends, the session host sends SIGHUP once to each program the command left. A program that did not choose to outlive its terminal ends. It is not killed at that time; if it runs on, the diagnostics log names it, and it ends with its session.
2. **What a command left is told by where it stands, not by its name.** It is a program of this provider's run, no parent ties it to the provider any more, and the leader of its kernel session is gone. That leader need not be a command's shell: a command that still runs may have started a launcher that made a kernel session of its own and ended. So the looks remember under which command they saw each kernel session. What a running command started is not told before that command ends. Where no look saw it, nothing is told while a command runs that may own it; the diagnostics log says so with `command_unknown`.
3. **What was meant to stay, stays, as far as the process table shows it.** A command that runs in the background keeps its shell, which the provider still holds. A daemon that leads a kernel session of its own is not told. Lervo's own background programs carry their mark. A daemon that forks twice leads no kernel session, so it looks like a leftover and is told: without a handler for SIGHUP it ends.
4. **A session's end still ends what a look saw under its provider.** This is ADR-0703's rule, and it holds for a daemon too, such as a browser whose tool was killed. A daemon that no look saw there stays after the session.
5. **A provider's run is named in its environment.** The session host starts each provider with `LERVO_SESSION_TAG=<session>:<start>`, and what it starts inherits the name. The session host reads environments from the system itself, which still holds them after a program changed its title.

## Alternatives rejected

- **A list of test runners or program names.** It misses the next tool and ends programs of the same name that belong elsewhere.
- **A limit on memory.** It ends work that needs the memory and leaves small programs behind.
- **SIGKILL at the command's end.** It takes from a program the choice `nohup` gives it, and any cleanup of its own.
- **Ending everything at the end of a turn.** Background work may run across turns.

## Consequences

- `nohup` keeps a program after its command only when the program leaves SIGHUP ignored. Node sets its own handling, so a `nohup node` ends. An agent that wants a program to go on uses its provider's background tasks or `lervo work wait --run`; the conversation's instructions say so. Until 2026-12-25 what such a program started was told all the same; [ADR-0948](0948-tell-only-the-first-of-a-line-of-left-programs.md) keeps it.
- A daemon that starts itself through two forks may have no leader in its kernel session. It then looks like a leftover and gets the SIGHUP. One that handles the signal reads its settings again or does what its handler says; one that does not, such as a plain Python program, ends. An agent that needs it to stay starts it as a background task or with `lervo work wait --run`.
- On macOS, a program of Apple's own, such as `/bin/sleep`, hides its environment. It is told only when an earlier look saw it or its kernel session under the provider, or when it shares its kernel session with a program that can be read. The kernel session of the provider itself does not count, because every provider of a session host is in it: the session host starts each in a process group of its own, not in a kernel session of its own. Such a program is left there, and its session may leave it too.
- Until 2026-12-25 a helper of a tool server that still ran, such as an MCP server, was told when the server had started it through a launcher that made a kernel session of its own and ended. [ADR-0947](0947-ask-whose-a-program-is-of-the-providers-own-child.md) keeps it until its server ends.
- A daemon whose tool was killed, such as a browser started detached, stays until its session ends, and longer when no look saw it under the provider. The diagnostics log names it.
- Looks now happen at each command's end and not only at a turn's, so they see more daemons under the provider, and a session's end ends those. That includes one that other sessions came to use, such as a build daemon.
- While anything else runs under the provider, what a short command left may wait for that program's end. A command that runs for about half a second while the provider is quiet is noted, so its leftovers do not wait.
- Until 2026-12-24 that note was taken only while the provider said it held background work. In the installed ADE 0.27.20, Claude Code kept a `git` helper of its own running for minutes and told nobody of it. The three workers of a test run whose runner was killed were then `command_unknown`: they ran on for more than eight minutes and grew from 335 MB to 2,899 MB together. The note is now taken at each quiet moment, whatever the provider tells.
- Terminal (PTY) sessions are not covered; their terminal hangs up what it ran. Codex runs in one, and Codex CLI 0.174.0 itself ended what its commands left: in two runs, five programs each, none ran on after its command.
