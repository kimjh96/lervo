# ADR-1126: Give the health refresh a core and say why health is late

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-1110](1110-refresh-repository-health-in-a-process-of-its-own.md) (the scheduling of the refresh process, and what a prompt reads when health is old)
Amended by: [ADR-1151](1151-judge-a-suite-that-failed-in-the-background-band-once-more-outside-it.md) (decision 2: a suite that failed in the band also leaves it, once)
Related: [ADR-0792](../../../distribution/0792-run-the-host-follower-at-interactive-priority.md) (the follower left the background band for the same cause), [ADR-0595](../0595-back-off-held-and-failing-residents-and-refresh-health-only-on-change.md), `pli_7c94f284`, `pli_6f743315`

## Context

ADR-1110 moved the refresh of repository health out of the resident's event loop into a process with the resident's own scheduling. After CLI 0.111.4 installed it on 2026-12-29 at 20:00Z, health was still old: every prompt until 20:14Z said so, 8 of 8 in this repository and 7 of 7 in another. Before the installation it was 655 of 655 and 451 of 451 since 14:28Z.

The process had not stopped. It had used 55 seconds of CPU in its first 42 minutes, at a load average of 31 to 43 on 10 cores. One refresh of this repository took 18 minutes. Another repository's failed at Git's own limit of 10 seconds, which holds for a process that runs at the same scheduling.

launchd runs the resident as `Background`. In a throwaway job of that type, a child stayed at priority 4 when it was started plainly, with `nice -n 19`, with `taskpolicy -c utility`, with `taskpolicy -B` on its process ID, or with `os.setPriority`. `taskpolicy -a`, which starts a program with the policies of an application, took it out. What each start then gets, at a load of 40 to 70 on 10 cores:

| Start of the child in a `Background` job | Priority | Share of a core, 5 runs | Uncached 16 KiB reads a second |
| ---------------------------------------- | -------- | ----------------------- | ------------------------------ |
| Plain, as ADR-1110 has it                | 4        | 1 to 29%                | 421 to 662, 3 runs             |
| `taskpolicy -a -c utility`               | 20       | 10 to 25%               | 1,025 to 2,129, 4 runs         |
| `taskpolicy -a`                          | 46       | 99 to 100%              | 11,206 to 20,008, 4 runs       |

A command from a shell runs at 31. `nice -n 19` changes none of the shares: with it, `-a` still got 99 to 100% in 23 runs, while a plain shell command got 33% at the median in the review of this decision. So `-a` alone goes before the owner's own commands.

The refresh was also held by its disk reads. A page of events of several types read a whole page of events, with their payloads, for every type, and kept one page of them. A first refresh that found no kept fold of the work ledger, and so read 254,000 events of 13 types, had not ended after 25 minutes at utility priority, with 1.3 million page reads. The installed CLI usually finds a kept fold and reads fewer such pages. How many it read is not known.

A prompt said only that health was old (`projection_stale`). Why it was old stood in the host's log, which no agent reads.

## Decision

1. **On macOS the refresh process runs at utility priority.** The resident starts it through `/usr/sbin/taskpolicy -a -c utility`, one band above background and below what the owner runs. `taskpolicy` replaces itself with the program, so the process ID, the channel, and the end stay as ADR-1110 describes. The Git it runs inherits the same. `apps/cli/src/resident-projection-launch.ts` holds the call. On other platforms nothing changes, because nothing puts the resident in such a band there.
2. **Only this process leaves the band.** The resident and all its cycles stay `Background`. A refresh is short, and every prompt of every agent reads what it writes.
3. **A page of several types chooses its sequences first.** The type index alone answers which events the page holds, and only those are read. `packages/event-store-sqlite/src/event-page-sql.ts` holds the query, and every reader of such pages gains by it.
4. **The resident records each refresh** in `.lervo/state/repository-health-refresh.json`: when it was asked for, when it ended, the code and time of the last failure, which stays until a refresh succeeds, and the times of the last one that ended well. It holds no message and no path. `apps/cli/src/repository-health-refresh-record.ts` writes and reads it. A record that cannot be written does not fail the refresh, and the host's log says so.
5. **A prompt that finds health old or missing says why**, in one line that starts with a fixed code: the failure's own code, or `resident_not_running`, `health_refresh_unfinished`, `health_refresh_slow`, `health_refresh_not_asked`, or `health_refresh_unrecorded`. A refresh asked for 10 minutes ago or more that has not ended is named before an earlier failure, because no other starts until it ends. One that ended well 10 minutes or more after it was asked for is named as slow, but only while it ended less than 15 minutes ago, the age at which the resident asks again. Health is valid for 20 minutes from the moment its refresh starts, so when it is old that soon after the end, more than 5 minutes had passed when it was written. Waiting behind other repositories does not make health old, and a refresh that ended longer ago does not explain it. `lervo application attention --json` carries the same as `health.refresh`.

## Rejected alternatives

- **`taskpolicy -a`, with or without `nice`.** The first version of this decision had it. It computes at a whole core and goes before a command of the owner's shell.
- **Raise the resident's priority.** Its cycles run for most of the day, and they would then compete with the owner's work. This stays rejected, as in ADR-1110.
- **Leave the process in the band and give it less to do.** With the query of decision 3 a plain start took 166 to 304 seconds for a first refresh, against 97 to 209 at utility priority beside it. A plain start also got as little as 1% of a core.
- **Accept older health.** Health of an hour ago would read as present.
- **Let the follower refresh health.** It runs outside the band already, but it would then answer for the knowledge host's state.

## Consequences

- The refresh gives way to the owner's work, so it takes longer on a busy Mac. The reads of four refreshes in a row, timed as the bundled CLI reads them, at a load of 20 to 64:

  | Repository, start | First refresh | The next three |
  | ----------------- | ------------- | -------------- |
  | `lervo`, utility  | 117, 209 s    | 1.4 to 21.2 s  |
  | `lervo`, plain    | 231, 304 s    | 2.2 to 16.1 s  |
  | `axli`, utility   | 97, 172 s     | 1.1 to 4.3 s   |
  | `axli`, plain     | 166, 277 s    | 1.9 to 8.9 s   |

  At a load above 64 with this query nothing was timed. At a load of 20 to 22 the review saw no gain from the priority: a median of 42% of a core at utility, 47% for a plain start, and 65% for a shell command, 6 runs each.

- A first refresh uses 11 to 21 seconds of CPU, most of it for the layout plan, and a later one 1.0 to 2.8. The review counted 14 refreshes and 15.2 seconds of CPU over 8 repositories in 487 seconds of CLI 0.111.4. That is about 113 seconds an hour, or 3% of a core, without the Git it runs.
- One page of 512 events of 20 types took 2.0 to 7.4 ms instead of 174 to 541 ms, at five places in each of two stores, with the same events.
- `taskpolicy` is part of macOS. When it is missing, the refresh fails with `health_refresh_process_unstarted` or `health_refresh_process_ended`, and the prompt names that code.
- A process that is killed while it refreshes leaves the record at `health_refresh_unfinished` until the next refresh is asked for.

## Verification

- Tests hold the call for each platform, start a real process through it, and read the priority the system gives it and its end. One holds that the page query takes its sequences from the index alone. Others run each state of the record through the reader and the line, with a record that does not read, one that cannot be written, and a resident that cannot be looked at.
- Not shown yet: the installed product. One installed day has to show, in the counts of `pli_6f743315`, how often prompts still find health older than 20 minutes, and how many seconds of CPU the process used. The day also has to count the refreshes that fail with `git_ignored_paths_unavailable`, Git's limit of 10 seconds: 108 on 2026-12-29 and 20 on 2026-12-30 so far, as the review counted. Whether the new priority makes them fewer is not known. When the process uses more than 5% of one core over that day, the refresh gets less to do before anything else is added to it.
