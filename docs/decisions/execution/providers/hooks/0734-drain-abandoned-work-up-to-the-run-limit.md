# ADR-0734: Drain abandoned work up to the run limit

Status: `accepted`
Decision date: 2026-12-06
Amends: [ADR-0711](0711-exit-a-context-server-process-only-for-work-still-running.md), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md)
Amended by: [ADR-0799](0799-free-a-served-stops-slot-while-its-turn-judgment-calls.md)
Related: [ADR-0722](0722-warm-the-context-server-only-in-a-quiet-time-and-name-the-work-behind-each-exit.md)

## Context

ADR-0711 made a context server process exit only for work still running after a hook, and waited two seconds for that work. With release 0.87.0 on the Mac, Sena's sample on 2026-12-06 still found the server replaced outside an upgrade. The exit lines named the work still running: `knowledge_delivery` for tool hooks, and `turn_freshness` for a Stop at 06:32:07 UTC.

- **Each exit fell in a host-wide stall.** Of the day's 1,073 Stop stage records, the slowest `lifecycle_inspection` stages came at the exit times: 3.6 s at 04:03:20 (exit at 04:03:19), 3.8 s at 06:32:04 (exit at 06:32:07), and 6.3 s at 06:46:55 (exit at 06:46:54). The day's median was 81 ms. These records came from other hooks in other processes, so every hook slowed at once, whatever its stage.
- **The abandoned work was not stuck.** The Stop at 06:32 recorded its turn-end freshness check as unchecked for `deadline_exceeded` at 06:32:01.705, and its process exited six seconds later. On an idle host the same steps took 40 to 280 ms. Copies of the Mac's stores showed no write lock held for a second or more over 35 minutes of sampling, and the host had no swap in use.
- **A fixed wait turned a stall into a replacement.** Work a deadline abandoned during a stall finishes a few seconds late. Waiting two seconds for it exited the process, and a cold process took the hooks that kept arriving during the stall.

## Decision

- **The drain waits up to the run limit.** After a hook, its process waits for the work the hook left running until that work settles, for at most the run limit: the hook budget plus five seconds, 20 seconds in all. The server's watchdog already ends a process at that limit, so the hook and its drain share one bound. `TERMINAL_CONTEXT_RUN_LIMIT_MS` names it for both.
- **Work still running at the run limit ends the process,** as before, and the exit line names that work in `running`. The reason is `run_limit` when the watchdog fires first, which it does whenever the hook took any time at all.
- Nothing else changes. Work after the drain keeps its own ten seconds, and a failed hook still exits.

### Rejected alternatives

- **A longer fixed drain, such as ten seconds.** A stall's length is not known in advance, and the run limit already bounds the time a process gives one hook.
- **Cancelling abandoned work at the deadline.** Git child processes could be signalled, but the store reads and the knowledge steps run synchronously or through libraries without a cancellation point. A partial cancellation would still leave work running into the next hook.
- **Exiting sooner but restarting warm.** A replacement still loads the runtime and its caches during the stall that caused it.

## Consequences

- A host stall of a few seconds no longer replaces the server or a lane.
- A process may stay busy up to the run limit after a hook whose work runs late. Lanes take the hooks that arrive meanwhile. When every process is busy, a hook is declined as `busy`, and its launcher runs it in process.
- Exits for abandoned work now mostly report `run_limit` instead of `undrained`.

## Verification

- `apps/cli/test/terminal-context-served-abandoned.test.ts`: work that ends six seconds after its deadline drains, and the process serves on. Before this change it did not drain. Work that never ends is reported as still running only at the run limit, and named.
- On the Mac after release, over two hours of normal load: no `contextServerExit` line outside an upgrade, with the server's process ID and start time unchanged.
