# Measurements of the evidence window read apart from a query's scan

Status: `measured`
As of: 2026-12-19

This page records how [ADR-0840](../../decisions/knowledge/maintenance/preparation/0840-read-the-evidence-window-apart-from-a-querys-scan.md) was measured. [The evidence](knowledge-query-evidence-apart.json) holds each run.

## Method

After is the CLI bundled from `5d6af3b7b`, the change ADR-0840 records. Later commits change only comments, tests, and documents. Before is the CLI bundled from `3bc889f20`, main before ADR-0840.

Both builds ran on one APFS clone of this repository at `3bc889f20`, which tracks 9,461 files. Before each run, the clone's evidence state, the build's own query-preparation caches, and the build's own copy of the user state are restored. Each build ran twice before the pairs, and the caches those runs left are what each run restores. The evidence window is the newest 4,096 execution events of a copy of this host's event store.

Each run is one `lervo knowledge query` process under `nice -n 5`, answering the same query with `--json`. It reports the wall time, the process CPU time, whether it prepared the corpus again, and a digest of every field of every hit. Odd pairs ran one build first and even pairs the other first.

- **Window moved.** Before each pair, the event store gains the next recorded event, so the window moves by one event per pair. The events that moved it were `context.selected` events.
- **Nothing changed.** The window and the repository stay as the caches left them. This case ran twice.

The window case ran from 22:13 to 22:21 UTC on 2026-12-18, and the two unchanged rounds from 21:54 to 22:00 and from 22:07 to 22:13. The one-minute load average was between 18.8 and 31.7 at each pair.

### Why both builds share one clone

An earlier round ran each build on its own fresh clone and CLI copy. On an unchanged repository it put after 467 ms of CPU time above before at the paired median. Two controls then ran the same build on both sides:

- The before build on its first clone and CLI copy, against fresh copies of both: the fresh copies used more CPU time in 8 of 8 pairs, 497.6 ms at the paired median.
- One CLI copy on the first clone, against a fresh copy of the clone: the fresh clone used more in 6 of 6 pairs, 396 ms at the paired median.

The difference came from the fresh copy, not from the change. Its cause was not found. File system call counts and the compile cache were the same on both sides. Page reclaims and system time were higher on the fresh copy. Every round on this page runs both builds on the same clone.

## Results

The median is the mean of the two middle runs. The p95 is the nearest rank, which over 16 runs is the largest.

| Case and part                  | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| ------------------------------ | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Window moved, CPU time         |   5,207 ms |  2,052 ms |  16,741 ms | 10,411 ms |    16 of 16 |                −3,136 ms |
| Window moved, wall time        |   7,892 ms |  3,043 ms |  52,747 ms | 14,971 ms |    16 of 16 |                −4,944 ms |
| Nothing changed (1), CPU time  |   2,019 ms |  1,999 ms |   2,681 ms |  3,456 ms |    10 of 16 |                 −70.3 ms |
| Nothing changed (1), wall time |   2,073 ms |  2,130 ms |  10,308 ms | 16,555 ms |     7 of 16 |                +338.5 ms |
| Nothing changed (2), CPU time  |   1,931 ms |  2,041 ms |   3,022 ms |  2,770 ms |     8 of 16 |                  +2.5 ms |
| Nothing changed (2), wall time |   2,175 ms |  2,240 ms |  13,256 ms | 10,177 ms |     7 of 16 |                   +28 ms |

All 96 runs gave the same answer digest, `b881a282f9ceb65e`. No run failed. When the window moved, before prepared the corpus again in 16 of 16 runs and after in none. When nothing changed, neither build prepared again.

In the first window pair, each build's run was its slowest: 16,741 ms and 10,411 ms of CPU time, at a load average of 28.4. Their cause was not found. Without that pair, CPU time is 5,177 ms and 5,387 ms at p50 and p95 before, and 2,036 ms and 2,149 ms after, lower in 15 of 15 pairs.

A moved window no longer costs a preparation: the query uses about 3.1 s less CPU time. On an unchanged repository, the two rounds differ by −70.3 ms and +2.5 ms of CPU time at the paired median, and after is lower in 10 and 8 of 16 pairs, which is within the spread between rounds.

## What an unchanged query still spends

After ran five more times on the same clone with nothing changed, each followed by a profiled run. The unprofiled runs used 1,829 to 2,085 ms of CPU time and 1,531 to 1,831 ms of wall time, gave the same answer, and did not prepare again. The table gives the main thread's inclusive time, the mean over the five profiles; a part's time includes the parts it calls.

| Part                                                                            |   Mean |
| ------------------------------------------------------------------------------- | -----: |
| Evaluating the CLI's modules at start, mostly `repository-runtime.js` (15.4 MB) | 183 ms |
| Building the lexical index from the prepared corpus                             | 152 ms |
| Reading the prepared corpus records and witness                                 | 135 ms |
| of which deserializing them                                                     | 117 ms |
| Reading and validating the verification suite                                   | 114 ms |
| of which loading `repository-runtime-validators.cjs` (8.4 MB) on first use      | 104 ms |
| Garbage collection                                                              | 105 ms |
| Ranking the query                                                               |  74 ms |
| Checking that the scanned files and Git state still hold, on the main thread    |  66 ms |
| Collecting the evidence window and other interactive sources                    |  66 ms |
| Quality evidence sections, the quality snapshot, and owner rule sources         |  73 ms |
| Main thread idle                                                                | 394 ms |

The main thread is idle while it waits on Git, files, and SQLite. The fingerprint check runs `git status` over the clone to find ignored paths. Run alone in the clone, that command took 180 to 230 ms of wall time and about 210 ms of CPU time, after a first run of 500 ms. The revision check takes 10 ms.

## Limits

The built CLI was measured, not the installed CLI. One repository at one size was measured. The host was under a load average of 17 to 32, and the p95 over 16 runs is the largest run, so one slow run sets it. The cause of the slow first window pair and of the fresh-copy difference were not found. The window moved by one `context.selected` event per pair; other event kinds were not measured. The profiles show the main thread only, so the idle time is not split between Git, files, and SQLite except by the separate `git status` runs.
