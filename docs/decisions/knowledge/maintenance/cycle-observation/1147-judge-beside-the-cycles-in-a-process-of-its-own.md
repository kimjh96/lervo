# ADR-1147: Judge beside the cycles in a process of its own

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0973](../../store/agent-memory/0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md), [ADR-1071](../../store/agent-memory/1071-judge-a-lesson-again-when-its-ground-changes.md) and [ADR-1065](../../documents/links/1065-compare-decision-records-beside-the-cycles.md) (where a pass runs; when one runs, what it asks, and how its calls are admitted do not change)
Related: [ADR-1110](1110-refresh-repository-health-in-a-process-of-its-own.md) (the same cause and the same remedy for health), [ADR-0991](../../store/agent-memory/0991-let-the-check-against-canon-follow-its-answers.md), [ADR-1126](1126-give-the-health-refresh-a-core-and-say-why-health-is-late.md), `pli_9b771cea`, `pli_4a0c2413`

## Context

Three judgments run beside the full cycles: agents' memory against the owner rules, memory whose ground moved, and decision records against each other. All repositories of the host share one gap for them, one call at a time (ADR-0973). On 2026-12-30 the check against the rules fell behind in this repository: 161 entries were due at the end of 12-28, and 769 at 14:51Z on 12-30. It needs about 1,560 calls a day and got about 1,000.

The gap is held from before the call until the resident has read the answer and given the gap back. The resident serves eight repositories on one event loop, and while a step of any cycle holds that loop, an answer that is there is not read and no other call may start.

In 15 minutes of the installed 0.111.7, at a load average of 28 to 40, the gap was held 83% of the time by 41 calls. Two of them held it 117 and 121 seconds, against 6.8 to 9.2 at the median. In another sample a provider answered in 7.5 seconds, and its ended process waited 26.2 seconds more until the resident took notice. The next 11 minutes had no such stretch: 60 calls, a quarter of them held for a second or more after their answer, 24 seconds at most. That is a rate of 308 calls an hour against 164.

## Decision

1. **The resident runs the passes of the three judgments in one process of its own**, `lervo knowledge worker --judgments`. It starts with the first pass, serves every repository of that resident, and lives as long as the resident.
2. **The resident still decides when.** The deadlines, the one pass at a time in each repository, a held repository, the back-off after a failure, the watch of the store, and the log lines stay where they are. The process gets a repository, a provider, and which judgment; it opens the storage itself and answers with the result of the pass. The comparison of decisions also answers which requests it read, so the resident can tell a later one.
3. **The passes run beside each other.** Each waits for the provider nearly all of its time, and the admission still lets one call through at a time on the whole host.
4. **It keeps the resident's scheduling.** It stays in the background band, and so do the provider processes it starts. ADR-1126 took the health refresh out of that band because health expires; a judgment does not.
5. **A stop gives the pass up and waits for it, for five seconds at most.** The pass ends its call and gives the gap back. When the resident is killed, the channel closes, and the process gives up every pass in the same way and ends. The host then ends the process with `SIGKILL`.
6. **A process that ended is reported and replaced.** Every pass waiting on it fails with `resident_judgment_process_ended` and its exit code or signal, and is tried again after the wait that any failed pass has. `resident_judgment_process_unstarted` and `resident_judgment_entry_unknown` mean what their counterparts mean in ADR-1110. `resident_judgment_stopped` is the resident's own stop and writes no line. A row in the admission table whose process is gone is dropped by the next caller, as before.

7. **A process that leaves a pass without an answer for 10 minutes is named in the log, and not ended.** The line starts with `resident_judgment_slow` and names the repository of the pass asked for longest ago, how long ago that was, and how many more wait. It comes again each time that wait has doubled. A pass starts no call after 5 minutes, and its last answer and the rest after it take 4 at most, so a pass that works ends before the line. A failure that did not end the pass is no answer to it. The checks go on when the process answers, and a restart of the resident starts another process. `apps/cli/src/slow-request-watch.ts` follows the requests, as it does for ADR-1110.

`packages/repository-knowledge-runtime/src/resident-judgments.ts` holds one pass of each judgment, `apps/cli/src/resident-judgment-worker.ts` the process, `apps/cli/src/resident-judgment-process.ts` the resident's side, and `apps/cli/src/resident-process.ts` what this process and that of ADR-1110 share: the start, the requests, the end, and the replacement.

## Rejected alternatives

- **Use the process that refreshes health.** One refresh used 13 seconds of CPU at a stretch and would hold the answers again. That process also runs above the background band, and the provider processes would leave the band with it.
- **Give the gap back when the provider's process ends, without the resident.** The next call could start, but only the resident starts one, and its loop is what is held.
- **Two calls at a time.** It would double the provider processes beside the owner's work to hide time in which nothing runs.
- **Ask about fewer entries, or about several in one call.** Machine-made lessons are held as often as others (116 of 1,722 in one repository), and several new entries in one call missed contradictions (ADR-0925).
- **Keep judging on the loop when the process cannot start.** A second path would hide that the first one is broken.
- **End a process that has not answered for long.** On a busy Mac, or after it slept, a process that is only slow would lose its answers, and what made it stand still would come back with the next one. Whether it happens at all is not known: the line is what would show it.

## Consequences

- One more process lives beside the resident. On a scratch repository without lessons it held 95 and 118 MB in two runs, beside 126 and 127 MB of the resident. Reading what is due took 0.8 seconds of CPU and peaked at 340 MB for a repository with 6,013 entries, and 307 MB for one with 3,604. The resident did that reading before. The most it holds with eight repositories is not measured.
- The process opens the project's storage for each pass. Opening and closing it took 3 to 57 ms in four tries each on two large repositories.
- `steps.json`, which keeps the failing steps of the memory upkeep, is now written by two processes. A cycle and a pass could already write over each other between their reads and writes. A failure lost this way is kept again when the step fails next, and one kept too long is cleared when it next succeeds.
- More calls are made in a day while entries are due, up to what the gap lets through. The day's need does not change.
- That the backlog falls on an installed release is not shown yet. One installed day is compared by the entries due and new, the calls, and the seconds the gap is held after an answer (`pli_9b771cea`).

## Measurements

A scene of 60 seconds with the built code and a temporary admission table: every answer comes from a program that sleeps for six seconds, and something holds the resident's loop for 10 seconds of every 20. One run each, side by side:

| Where the pass runs    | Answers | Gap held, median | Gap held, longest |
| ---------------------- | ------- | ---------------- | ----------------- |
| On the resident's loop | 7       | 11.1 s           | 13.9 s            |
| In its own process     | 10      | 6.0 s            | 6.0 s             |

It shows the mechanism, not the gain: how long the installed resident's loop is held differs from hour to hour, as the two samples above do.

With the bundled CLI on a scratch repository, the process started 33 and 53 seconds after its resident, with the first pass. After a `SIGTERM` to the resident it was gone within 0.2 seconds, and after a `SIGKILL` within 0.3. No provider answered in that scene, so an answer of a real provider through this process has not been seen yet.

## Verification

- `apps/cli/test/resident-judgment-process.test.ts`: a pass goes on while the resident's loop is held; one process for every repository and judgment, and another after it ended; a failure that did not end a pass; a process that cannot start; a stop; a process that stands still is named after 10 minutes, goes on when it is let go, and is not named once it is gone.
- `apps/cli/test/slow-request-watch.test.ts`: when a line is due, and the words of both lines.
- `apps/cli/test/fixtures/judgment-worker.mjs` is the process those tests start in place of the CLI.
- `apps/cli/test/resident-judgment-worker.test.ts`: passes beside each other, one given up, and the end of the resident.
- `packages/repository-knowledge-runtime/test/resident-judgments.test.ts`: one pass of each judgment: its provider, its store opened and closed, a store that takes no write, a failure kept as its step's, and a stop that is none.
- `apps/cli/test/knowledge-host-residents.test.ts`: every resident of a host is given the host's one process that judges.
- `packages/repository-knowledge-runtime/test/resident-decision-comparison.test.ts`: the requests a pass read in another process.
- `packages/repository-knowledge-runtime/test/resident-memory-canon.test.ts`: the watch of the store, and a failure the pass's record could not keep.
