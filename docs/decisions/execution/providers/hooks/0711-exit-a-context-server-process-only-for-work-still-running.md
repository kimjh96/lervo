# ADR-0711: Exit a context server process only for work still running

Status: `accepted`
Decision date: 2026-12-04
Amends: [ADR-0677](0677-serve-concurrent-hooks-in-context-server-lanes.md), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md)
Amended by: [ADR-0722](0722-warm-the-context-server-only-in-a-quiet-time-and-name-the-work-behind-each-exit.md) (each exit line names the work still running), [ADR-0734](0734-drain-abandoned-work-up-to-the-run-limit.md) (the drain waits up to the run limit instead of two seconds)
Related: [ADR-0705](0705-keep-context-server-lanes-light-and-name-each-replacement.md), [ADR-0645](0645-answer-an-unserved-prompt-from-the-cached-base.md)

## Context

A context server process, the server or a lane, exits after a hook so that work the hook abandoned never runs beside the next one. It decided this two ways: by work still running 250 ms after the hook, and by time, when the hook ran past half its budget (7.5 s). ADR-0705 made each exit name its cause and left the follow-up to decide whether a hook that drained completely after half the budget still needs to exit.

With release 0.83.0 on the Mac, the follower's log named 32 exits from 01:33 to 04:49 UTC on 2026-12-04: `undrained` 20 (9 prompts, 9 tool hooks, 2 Stops), `overran` 11 (5 prompts, 6 Stops), and `run_limit` 1. A measurement over two hours counted 16.

- **Most exits were the time rule.** `overran` is the time rule by definition. A prompt that answers before its records (ADR-0636) reported `undrained` whenever it ran past 7.5 s, because its drain also returned false for the time. At 04:15:50 the server and lane 2 exited together after prompts of 9.85 s and 9.93 s whose every stage completed.
- **A claim answers early too.** It then waits up to five seconds for a claim that took the scheduler lock, so a claim under load passed 7.5 s with all its work finished, and exited as `undrained`.
- **Exits fed each other.** An exit replaces the process with a cold one, and when the server exits its lanes go with it. Right after the 0.83.0 upgrade, 12 exits came within four minutes. While no server listened, six prompts got the cached base (`no_server`, `unreachable`) instead of fresh context.
- **Time does not show abandoned work.** A slow hook whose work all finished left nothing behind. Work a deadline gave up on is known exactly where it is given up, and a fast hook can leave some.

## Decision

- **A deadline reports the work it abandons.** `withinTerminalDeadline`, and the claim path's own waits (the claim decision, its settle and record waits, the branch recheck, and the branch snapshot), report the operation they stop waiting for. The session start's recall of an agent's own notes now waits through `withinTerminalDeadline` too, since its read keeps the store open past its one-second limit. While a context server process serves a hook, it counts each such operation as work to drain, as it does a stage's own work.
- **Only work still running ends the process.** After a hook, the process waits up to two seconds for that work and exits only if some still runs. How long the hook took no longer matters, and `overran` is no longer a reason.
- **The drain waits two seconds instead of 250 ms.** Waiting holds one process busy while a lane takes the next hooks. Exiting cost a cold process for every hook after it.
- **The work after the drain is timed on its own.** The run limit, the hook budget plus five seconds, covers the hook and its drain. Keeping a checkout's cached base after a prompt gets its own ten seconds, so a hook that used most of the run limit is not ended for the time while that bounded work runs.
- The exit after a failed hook stays as it was.

### Rejected alternatives

- **A longer time limit.** It keeps exiting slow hooks that left nothing behind, and still misses a fast hook that abandoned work.
- **Never exiting.** Work a deadline abandoned may still hold a store handle or read the session's values when the next hook applies its own.

## Consequences

- A slow hook no longer replaces the process, so the cold-restart cascade has nothing to start from.
- A process may stay busy up to two seconds after a hook that left work running.
- The exit reasons in the follower's log are `undrained`, `left_running`, `failed`, and `run_limit`.

## Verification

- `apps/cli/test/terminal-context-served-abandoned.test.ts`: after a 9-second hook whose work finished, the process serves on. It waits for abandoned work that ends, and exits for abandoned work that does not. All three failed before this change.
- `apps/cli/test/terminal-context-server.test.ts`: the work after the drain runs past the run limit without ending the process. It failed before this change.
- On the Mac after release: count `contextServerExit` lines over two hours (target: at most one) and cached-base deliveries (target: none from `no_server` or `unreachable`).
