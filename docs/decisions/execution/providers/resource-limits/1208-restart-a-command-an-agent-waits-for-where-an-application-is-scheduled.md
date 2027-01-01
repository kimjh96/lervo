# ADR-1208: Restart a command an agent waits for where an application is scheduled

Status: `accepted`
Decision date: 2027-01-01
Related: [ADR-1157](1157-schedule-the-hook-answering-processes-as-an-application-on-macos.md) (the band, and the processes that answer hooks), [ADR-1102](../../../distribution/runtime-bundle/1102-load-only-the-running-commands-code-from-a-split-runtime.md) (what the entry loads), [agent memory performance](../../../../specifications/knowledge/knowledge-store/agent-memory-performance.md), `pli_8c593a98234a086642e897a7`

## Context

A frequent CLI command should take 1 s or less at p95. Over a day of the installed 0.111.9, `lervo agent memory recall` had a p95 of 3,648 ms, and CPU time was 19% of the wall time.

On 2027-01-01 the installed 0.111.12 ran `recall` 20 times at a load of 39 to 41 on 10 cores, in turns with the same command started through `taskpolicy -a`. The system counts how long a process's threads were running or ready to run. Medians:

| What                              | As a shell's command | Through `taskpolicy -a` |
| --------------------------------- | -------------------- | ----------------------- |
| Wall time, median / p95           | 1,015 / 1,262 ms     | 153 / 186 ms            |
| CPU time                          | 221 ms               | 167 ms                  |
| Running or ready, all threads     | 1,065 ms             | 214 ms                  |
| Read from disk, mean              | 0.4 MB               | 0.2 MB                  |
| Git processes                     | none                 | none                    |
| Start of Node alone, median / p95 | 37 / 91 ms           | 28 / 38 ms              |

So the command waited for its turns on a core. The raised command reads the same files and takes the same locks, and its whole run took 153 ms, so the disk and the locks are at most a part of that. At this load nothing else that was measured explains the other 860 ms.

A shell's command runs at priority 31, and so does every check and build of the agents. With more of those than cores, a command that needs a fifth of a second of CPU time waits behind them at each of its turns.

## Decision

1. **On macOS, the entry restarts a command that an agent waits for in the application band.** `apps/cli/src/waited-command-band.ts` decides it and `apps/cli/src/bin.ts` asks it first. `packages/node-work-admission/src/scheduling-band.ts` stays the one place that knows how a program enters a band.
2. **The restart replaces the process.** `process.execve` keeps the process ID, the terminal, and the three standard streams, so whoever started the command sees one command and its exit code. Node closes every other file it inherited, such as the one a shell opens for `<(...)`. A command with an argument that names such a file, a path in `/dev/fd/`, is therefore not restarted. A variable with the process ID keeps it from restarting twice. A command that the restarted one starts has another ID, so it decides for itself.
3. **Only named commands.** They run many times a day, an agent waits for them, and they answer from kept state. `knowledge query`, `knowledge lint`, and `knowledge rules violations` are left out, because their work grows with the repository and would hold a core the owner's applications want.
4. **Only while the host is busy.** With a load average of one a core or less, the command goes on as it is and pays for no second start of Node.
5. **Background work stays where it is.** A command that carries the mark of what Lervo runs behind a session (`LERVO_BACKGROUND`, `apps/cli/src/background-mark.ts`), such as one in a program handed to `lervo work wait --run`, is not restarted, because no agent waits for it. A process that `taskpolicy` put in the background or utility band keeps that band through the restart.

## Rejected alternatives

- **Make the command cheaper first.** Its CPU time is 0.2 s, and the wait grows with the load, not with that time. `pli_8c593a98234a086642e897a7` still has to reduce the CPU time of `work list` and `knowledge rules`.
- **Lower the agents' checks instead.** ADR-1157 rejected it: Lervo starts only some of what loads the Mac. `pli_203b0f02ed91bdf025768857` counts the heavy commands that could be held.
- **Put a shell script that calls `taskpolicy` in place of the `lervo` link.** It would save the first start of Node, about 50 ms here. Installing, rolling back, and the hook runtime all read that link to find the running release, and an install through npm has no such script.
- **Raise every command.** A scan of the repository would then compete with the owner's applications.

## Consequences

- The named commands compete with the owner's applications for short times. A process in the same band that works 4 ms of every 16, as a screen that draws does, was not late by 16 ms in any of 500 ticks beside 8 raised commands at once, in two scenes at a load of 42 to 44. Its p95 was 1.0 ms late, as it was with no command beside it.
- A Node older than 22.15 has no `process.execve`, and another platform has no such band. There the command runs as before.
- The Git hooks' `lervo knowledge gate` is not among the named commands. It counts its own limit from the start of its process, and a restart would hide the time before it from that count.

## Failure meaning and privacy

No event, state, or failure code is added, and nothing new is recorded. When `/usr/sbin/taskpolicy` cannot be run, the command goes on as it is.

## Verification

- `apps/cli/test/waited-command-band.test.ts`: the call, the commands it is for and not for, a host that is not busy, a process that was restarted, a child of one, an argument that names an open file, a command with the background mark, another platform, and a Node without `execve`. On macOS a real process keeps its ID, input, arguments, Node flags, and exit code, writes nothing to its error output, and runs at a higher priority than a command that is not named. Another reads a file that whoever started it opened for it.
- The same build without and with the restart took turns, each with a home of its own and a clone of the store, 20 rounds at a load of 30 to 37. The answers were equal in every round. Median / p95:

| Command               | Wall, before     | Wall, after  | CPU, before  | CPU, after   |
| --------------------- | ---------------- | ------------ | ------------ | ------------ |
| `agent memory recall` | 529 / 954 ms     | 184 / 228 ms | 215 / 227 ms | 200 / 211 ms |
| `agent memory show`   | 456 / 1,007 ms   | 180 / 226 ms | 201 / 215 ms | 191 / 206 ms |
| `work list`           | 1,126 / 1,522 ms | 306 / 544 ms | 379 / 420 ms | 335 / 390 ms |
| `knowledge rules`     | 930 / 1,285 ms   | 266 / 324 ms | 345 / 369 ms | 293 / 320 ms |

- Not shown yet: the installed product over a day, and a load above 47. The day of 0.111.9 had a load average of 60 or more in a fifth of its runs.
