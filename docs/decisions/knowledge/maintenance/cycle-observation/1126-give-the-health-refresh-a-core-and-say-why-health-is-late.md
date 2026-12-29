# ADR-1126: Give the health refresh a core and say why health is late

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-1110](1110-refresh-repository-health-in-a-process-of-its-own.md) (the scheduling of the refresh process, and what a prompt reads when health is old)
Related: [ADR-0792](../../../distribution/0792-run-the-host-follower-at-interactive-priority.md) (the follower left the background band for the same cause), [ADR-0595](../0595-back-off-held-and-failing-residents-and-refresh-health-only-on-change.md), `pli_7c94f284`, `pli_6f743315`

## Context

ADR-1110 moved the refresh of repository health out of the resident's event loop into a process with the resident's own scheduling. After CLI 0.111.4 installed it on 2026-12-29 at 20:00Z, health was still old: every prompt until 20:14Z said so, 8 of 8 in this repository and 7 of 7 in another. Before the installation it was 655 of 655 and 451 of 451 since 14:28Z.

The process had not stopped. It had used 55 seconds of CPU in its first 42 minutes, at a load average of 31 to 43 on 10 cores. One refresh of this repository took 18 minutes. Another repository's failed at Git's own limit of 10 seconds, which holds for a process that runs at the same scheduling.

launchd runs the resident as `Background`. In a throwaway job of that type, a child stayed at priority 4 when it was started plainly, with `nice -n 19`, with `taskpolicy -c utility`, with `taskpolicy -B` on its process ID, or with `os.setPriority`. `taskpolicy -a`, which starts a program with the policies of an application, took it out.

| Start of the child in a `Background` job | Share of a core, load 24 to 43      |
| ---------------------------------------- | ----------------------------------- |
| Plain, as ADR-1110 has it                | 1 to 43%, 9 runs, 14% at the median |
| `taskpolicy -a -c utility`               | 6 to 18%, 5 runs                    |
| `taskpolicy -a nice -n 19`               | 99 to 100%, 23 runs                 |

The reads of one refresh of a large repository, four in a row, were timed side by side in two such jobs at a load of 43 to 55. Started the new way, they took 31.9, 2.5, 2.5, and 2.7 seconds. Started plainly, the first had not ended after 268 seconds, with 6.6 seconds of CPU. Whether the background band held it back by its CPU or by its disk reads was not taken apart.

A prompt said only that health was old (`projection_stale`). Why it was old stood in the host's log, which no agent reads.

## Decision

1. **On macOS the refresh process leaves the background band and yields inside the next one.** The resident starts it through `/usr/sbin/taskpolicy -a /usr/bin/nice -n 19`. Both replace themselves with the next program, so its process ID, its channel, and its end stay as ADR-1110 describes. The Git it runs inherits the same. `apps/cli/src/resident-projection-launch.ts` holds the call. On other platforms nothing changes, because nothing puts the resident in such a band there.
2. **Only this process leaves.** The resident and all its cycles stay `Background`. A refresh is short, and every prompt of every agent reads what it writes.
3. **The resident records each refresh** in `.lervo/state/repository-health-refresh.json`: when it was asked for, when it ended, and the code and time of the last failure, which stays until a refresh succeeds. It holds no message and no path. `apps/cli/src/repository-health-refresh-record.ts` writes and reads it. A record that cannot be written does not fail the refresh, and the host's log says so.
4. **A prompt that finds health old or missing says why**, in one line that starts with a fixed code: the failure's own code, or `resident_not_running`, `resident_unread`, `health_refresh_unfinished`, `health_refresh_not_asked`, or `health_refresh_unrecorded`. `lervo application attention --json` carries the same as `health.refresh`.

## Rejected alternatives

- **Raise the resident's priority.** Its cycles run for most of the day, and they would then compete with the owner's work. This stays rejected, as in ADR-1110.
- **Leave the process in the band and give it less to do.** Leaving out the layout plan would save 4 of the 24 seconds of a first refresh. At 2% of a core the rest still takes longer than health is valid.
- **Accept older health.** Health of an hour ago would read as present.
- **Let the follower refresh health.** It runs outside the band already, but it would then answer for the knowledge host's state.

## Consequences

- While the process computes, it takes a whole core, also with `nice -n 19`. A short command that ran beside it took 228 to 242 ms at the median instead of 206 to 213 ms, 9 to 17% longer, in the larger of three comparisons (84 to 105 runs of each). The two earlier ones gave 9% and 48%, with fewer runs and a changing load.
- It computes for a small part of the time. A later refresh of a large repository used 2.4 to 7.4 seconds of CPU, and the first one after a start 24 to 39. What this comes to in one hour of the installed product is not known yet.
- The two programs are part of macOS. When one is missing, the refresh fails with `health_refresh_process_unstarted` or `health_refresh_process_ended`, and the prompt names that code.
- A process that is killed while it refreshes leaves the record at `health_refresh_unfinished` until the next refresh is asked for.

## Verification

- Tests hold the call for each platform, start a real process through it, and read its niceness and its end. Others run each state of the record through the reader and the line, with a record that does not read, one that cannot be written, and a resident that cannot be looked at.
- Not shown yet: the installed product. One installed day has to show, in the counts of `pli_6f743315`, how often prompts still find health older than 20 minutes, and how many seconds of CPU the process used. When it uses more than 5% of one core over that day, the refresh gets less to do before anything else is added to it.
