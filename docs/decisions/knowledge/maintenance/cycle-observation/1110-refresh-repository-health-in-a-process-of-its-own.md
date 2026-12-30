# ADR-1110: Refresh repository health in a process of its own

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0595](../0595-back-off-held-and-failing-residents-and-refresh-health-only-on-change.md) (where the refresh runs; when it is due does not change), [ADR-0923](../../../operations/trace/0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md) (whose slot the lifecycle inspection runs in)
Amended by: [ADR-1126](1126-give-the-health-refresh-a-core-and-say-why-health-is-late.md) (the scheduling of the process, and what a prompt reads when health is old)
Related: [ADR-0894](0894-wait-for-git-without-holding-the-other-repositories.md), [ADR-0601](../0601-read-queues-health-inputs-and-retention-roots-once-per-change.md), [ADR-0892](../../../foundation/0892-run-a-time-limited-process-through-one-owner.md), `pli_cbf3746d`, `pli_6f743315`

## Context

Health expires after 20 minutes. In the two hours after CLI 0.111.2 was installed on 2026-12-29, 57 of 82 prompts of this repository's agents said that health was unknown because it was older. On the whole day before, it was 8 of 686.

One resident process serves eight repositories on one event loop, and each refresh ran on that loop too. A refresh makes many small reads, and between two of them it waits for whatever step of any repository's cycle runs next. One refresh took 53 minutes.

What held the loop is not one step. In the first 1.1 hours of 0.111.2 the cost lines name these, in minutes of held loop per hour: convergence 8.5, retention 6.4, agent memory 4.1, two freshness scans 3.6 and 2.8, the layout part of discovery 3.5, the practice observation of terminal skills 3.4, the bridge check 2.4, and smaller ones, 48.9 in all.

Most of that time is not work either. The change fence used 0.3 seconds of CPU at the median and held the loop for 4.1 seconds. Over all its calls the held time was 18 times the CPU time, against 3.4 times in 0.108.1. The Mac's load average was near 40 on 10 cores, and launchd runs the resident as background work, so it is ready to run and does not get a core.

## Decision

1. **The resident refreshes its projections in one process of its own**, `lervo knowledge worker --projections`. It starts with the first refresh, serves every repository of that resident, and lives as long as the resident. Its scheduling is the resident's, so the owner's work still comes first.
2. **The resident still decides when.** Due times, the single flight per repository, back-off, `movedAt`, and the failure line stay where they are. A failure crosses with its name, code, and message.
3. **One refresh runs at a time**, in the order they were asked for. Together they would all end when the last one does, and each one's Git would run into its time limit while the others hold the process.
4. **A process that ended is reported and replaced.** Every refresh waiting on it fails with `health_refresh_process_ended` and its exit code or signal, and the next refresh starts another one. A process that could not start fails with `health_refresh_process_unstarted` and the system's code. A resident that did not start as the `lervo` command cannot start one and says `health_refresh_entry_unknown`.
5. **A stopping resident does not wait for a refresh.** Its wait ends at once, without a failure line, because the stop is the reason. The resident ends the process with `SIGKILL`: it has nothing to put away, and one that stands still takes no other signal and would keep the resident from ending. The process also ends when the resident is killed, because its channel closes.
6. **No cycle waits for a refresh.** A cycle offers one and ends. A change that comes while the repository's refresh is asked for or runs is offered once more after it, however many there were.
7. **A slow refresh is said, not ended.** Once the refresh at the head of the line was asked for 10 minutes ago, half of the age at which health expires, the resident's log gets one line with the code `health_refresh_slow`: the repository whose refresh holds the process, for how long, how long ago it was asked for, and how many wait behind it. The next line comes when that wait has doubled, or 10 minutes later for another repository. A refresh of a stopped repository that still runs is named too.
8. **The snapshot scan and the lifecycle inspection move with the refresh** and keep their one slot, now in that process.

## Rejected alternatives

- **Make the long steps shorter.** There are dozens, and a step that waits for a core is long whatever it does.
- **Raise the resident's priority.** Background work yields to the owner's.
- **A worker thread.** It loads the same code into a heap of its own, and its crash or its memory limit takes the resident with it.
- **Accept older health.** Health that is an hour old would then read as present.
- **End a refresh after a time limit.** A sound refresh of a large repository can take 30 minutes at background priority. Each one would be ended, and its health would never be written.
- **Let a cycle wait for its refresh, as before.** The line is shared, so one refresh that does not end would stop the upkeep of every repository. In a scene with three repositories and a refresh process that stood still, the other two ran one cycle each in 250 seconds, against seven each beside a process that ran.
- **Keep the refresh on the loop when the process cannot start.** A second path would hide that the first one is broken.

## Consequences

- One more process lives beside the resident. On a scratch repository it held 152 and 163 MB in two runs. On this repository a process that only made the refresh's reads held 470 to 560 MB at normal priority. Part of it was the resident's before.
- The first refresh of a process parses every source file again for the layout plan, which was 13 seconds of CPU for this repository. The resident's cycles parse them for themselves. At the 2 percent of a core that a background process got at a load near 40, that alone is about ten minutes, so health can expire once after each start. A process of an unpackaged build, which also folded the work records from the start, did not finish its first refresh in 30 minutes of background scheduling, with 39 seconds of CPU after 28 of them.
- One long refresh makes the health of every other repository of the resident late, because they share one line. Before, each repository's refresh waited only for the loop. A refresh that never ends leaves the health of all of them to expire until the resident starts again; their upkeep goes on, and the log names the repository that holds the line. With one large and two small repositories, the small ones waited 317 to 322 seconds for their first health, in one run of this version and one of the version before.
- Later refreshes read what changed. Two of them used 2.1 and 2.4 seconds of CPU.
- That the installed resident now keeps health inside 20 minutes is not shown yet. One installed day is compared with the counts above, by the same count of prompts (`pli_6f743315`).
