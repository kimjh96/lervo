# ADR-1157: Schedule the hook-answering processes as an application on macOS

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0792](../../../distribution/0792-run-the-host-follower-at-interactive-priority.md) (the server and its lanes no longer run at the follower's own priority)
Related: [ADR-1151](../../../knowledge/maintenance/cycle-observation/1151-judge-a-suite-that-failed-in-the-background-band-once-more-outside-it.md) (the band), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md), `pli_22a1946f`

## Context

A Lervo hook should add at most 200 ms to an agent's tool call at p95. On 2026-12-30, 26.2% of 62,193 installed tool hooks took longer. The share grew with the load of the Mac. With no other hook beside it, it was 7.8% of 7,308 at a load of 2 to 3 per core, and 25.0% of 13,057 at a load above 4.

No single step held the time. The installed server's fast runs of the knowledge hook took 70 ms and 74 ms of CPU. The same bytes on a copy of the same stores, on a quieter Mac, took 24 ms and 28 ms, and each step was 2 to 3 times shorter.

ADR-0792 raised the server from the utility band to the priority of the provider that waits on it, 31. That is also the priority of every command of a shell: the type checks, linters, and test runs of the agents. With more of those than cores, the server waits for its turn among them. `taskpolicy -a` starts a program at 46, as an application runs. A fixed CPU loop beside 20 busy processes, at a load of 28 on 10 cores, 16 runs each:

| Started                         | p50      | p95      |
| ------------------------------- | -------- | -------- |
| Plain                           | 1,980 ms | 2,369 ms |
| `taskpolicy -a`                 | 408 ms   | 451 ms   |
| Plain, at a load of 7 (40 runs) | 371 ms   | 397 ms   |

## Decision

1. **On macOS, the context server and each of its lanes start through `taskpolicy -a`.** `apps/cli/src/terminal-context-process.ts` starts both. `packages/node-work-admission/src/scheduling-band.ts` stays the one place that knows how a program enters a band.
2. **Each is started that way on its own.** The band is not inherited: a child of such a process runs at 31. So a lane needs the call too, and what the server starts besides, such as Git, stays where a command is.
3. **Nothing else moves.** The follower keeps its `Interactive` type, and other platforms start the processes as before.

`taskpolicy` replaces itself with the program, so the process ID, the channel, signals, and exit codes are those the supervisor and the server already read.

## Rejected alternatives

- **Make each step cheaper first.** Every step was slow by the same factor, so no step was the cause. Work that a hook repeats is still worth removing, but it would be slowed as before.
- **Lower the agents' checks instead.** Heavy checks already take a host slot (ADR-0717), and Lervo starts only some of what loads the Mac.
- **Raise the hook client too.** It is worth doing: the client alone took more than 200 ms in 7.0% of the hooks, and a bare Node start beside those 20 processes took 88 ms at p95 plain and 46 ms raised. Its command is in settings that a repository commits for every platform, so it is a decision of its own.

## Consequences

- The server and at most two lanes compete with the owner's applications, no longer only with commands. The installed server used 8 minutes of CPU in 86, about a tenth of one core, and each hook has its run limit. A process in the same band that works 4 ms of every 16, as a screen that draws does, was late by 2.0 ms at p95 beside a plain server, beside a raised one, and without any. None of its 688 ticks in each scene was late by 16 ms. That was one run of 11 seconds a scene, with a load of 45 at its end.
- Warming the checkouts runs in the server, so it runs in that band too. It keeps its own quiet-time rule (ADR-0722).
- Without `/usr/sbin/taskpolicy` the server does not start. Its supervisor tries again and backs off, and hooks run in their own process meanwhile, as on a host without a server.

## Failure meaning and privacy

No event, state, or failure code is added, and nothing new is recorded.

## Verification

- `apps/cli/test/terminal-context-process.test.ts`: the call for the server and a lane on macOS and elsewhere. A started process has the ID its starter sees, answers on its channel, and ends with its own code; on macOS its priority is above its child's.
- `apps/cli/test/terminal-context-process-wiring.test.ts`: the supervisor and the server start their processes through that call.
- The bytes of 0.111.7 on a copy of this repository's stores, where only the server's band differed, taking turns, p50/p95 in ms:

| Load, calls at once, calls per tool | Read                    | Edit                    | Bash                    |
| ----------------------------------- | ----------------------- | ----------------------- | ----------------------- |
| 24, 1, 28                           | 43.0/123.4 → 34.6/112.3 | 48.7/130.2 → 32.2/85.4  | 44.6/111.1 → 33.0/142.3 |
| 35, 1, 22 to 23                     | 74.4/218.6 → 27.3/82.1  | 97.8/215.4 → 27.6/53.6  | 92.4/326.6 → 29.9/104.6 |
| 42, 2, 25 to 26                     | 59.4/145.9 → 37.0/133.2 | 45.7/152.5 → 37.8/166.1 | 82.4/361.6 → 41.7/203.4 |

- With so few calls a p95 is one or two of them. One of the nine got worse, Bash at a load of 24, and one stayed above 200 ms.
- In a throwaway launchd job of type `Interactive`, as the follower's, a plain child ran at 31 and a raised one at 46.
- Not shown yet: the installed product. The share of tool hooks over 200 ms on a whole installed day, by load and by hooks beside, has to be read next to that of 2026-12-30.
