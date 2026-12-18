# Measurements of a query walk made concurrent

Status: `measured`
As of: 2026-12-19

This page records how [ADR-0835](../../decisions/knowledge/maintenance/preparation/0835-walk-a-querys-repository-concurrently-in-recorded-order.md) was measured. [The evidence](knowledge-query-concurrent-walk.json) holds each run.

## Method

Before and after are the built `@lervo/repository-knowledge` package at `07d8a0387` and the same package with this change, in one worktree. Both ran on one clone of this repository at `2e02e9df5` that shares the registered checkout's `.lervo` state, so every preparation cache is warm and nothing changed between runs. The clone holds 9,351 sources, and the fingerprint records 9,349 files.

Each run is one process under `nice -n 10`. It loads the project manifest, the knowledge policy, the generated paths, and the file read cache as a query does, then calls `readRepositoryKnowledgeSources` with a fingerprint recorder. A timer added to the measured copies of both builds, and not to the source, covers the walk alone: before, the recursive walk; after, the concurrent walk and the replay of its steps. The run also reports the wall time of the whole call and the CPU time of the process during it.

The 32 pairs ran in two sets, 12 and then 20, with the same script. Odd pairs ran the before build first and even pairs the after build first. One-minute load averages were 23.2 before the first set and 32.7 after the second.

## Results

The median is the mean of the two middle runs of 32, and p95 is the 31st of 32 runs in ascending order.

| Part                             | Before p50 | After p50 | Before p95 | After p95 |
| -------------------------------- | ---------: | --------: | ---------: | --------: |
| Walk, wall time                  |   3,390 ms |  2,040 ms |   6,742 ms |  3,256 ms |
| Whole call, wall time            |   4,736 ms |  3,275 ms |   9,702 ms |  8,154 ms |
| Process CPU time during the call |   1,123 ms |    786 ms |   1,356 ms |    875 ms |

The walk took less wall time in 28 of 32 pairs, the whole call in 22, and the process less CPU time in 31. The CPU saving is not attributed by part. The change no longer resolves and relativizes each entry's path, and it compares names with one reused collator instead of `localeCompare`. The wall-time saving is listings and stats no longer waiting for each other.

The rest of the call, its wall time less the walk's, took longer after the change in 22 of 32 pairs: 820 ms before and 1,019 ms after at the median, and 3,633 ms and 4,898 ms at p95. That part runs the same code in both builds. The next section measures that part again.

## The rest of the call, by part

A second set of 32 pairs timed each part of the call apart, to find where the rest of the call spent the 199 ms. The builds, the clone, and the order of each pair were the same. Marks added to the measured copies of both builds, and not to the source, split the call into the parts below, and a `gc` performance observer gave the garbage collection time inside each part. One-minute load averages were 30.7 before the set and 37.4 after it. [The evidence](knowledge-query-concurrent-walk.json) holds each run under `afterWalkAttribution`.

| Part                                 | Before p50 | After p50 | Before p95 | After p95 | Longer after |
| ------------------------------------ | ---------: | --------: | ---------: | --------: | -----------: |
| Walk and replay of its steps         |   3,821 ms |  2,403 ms |   7,399 ms |  3,783 ms |      4 of 32 |
| Replay of the steps alone            |          — |  1,129 ms |          — |  1,632 ms |            — |
| Rest of the call                     |     740 ms |    753 ms |   1,503 ms |  1,821 ms |     19 of 32 |
| Git revision and status at the start |      41 ms |     73 ms |     149 ms |    197 ms |     22 of 32 |
| Git-ignored paths                    |      86 ms |    104 ms |     302 ms |    357 ms |     19 of 32 |
| Taxonomy and fingerprint layout      |      36 ms |     34 ms |     210 ms |    108 ms |     13 of 32 |
| Retained content reads               |     337 ms |    409 ms |     821 ms |    857 ms |     18 of 32 |
| Git revision at the end              |      95 ms |     74 ms |     355 ms |    412 ms |     13 of 32 |
| Whole call                           |   4,356 ms |  3,041 ms |   8,115 ms |  5,039 ms |      7 of 32 |
| CPU time, rest of the call           |     158 ms |    155 ms |     189 ms |    199 ms |     16 of 32 |
| CPU time, walk and replay            |     880 ms |    691 ms |   1,112 ms |    757 ms |      1 of 32 |

This set did not show the increase. The rest of the call took 13 ms longer at the median of runs and 68 ms at the median of the differences within a pair, was longer in 19 of 32 pairs, and used the same CPU time. No part of it was longer in more than 22 pairs, and no part's median difference within a pair passed 21 ms; the medians of runs differ more, by 72 ms for the retained content reads, because the slowest runs of each build fall in different pairs. Garbage collection during the call took 87 ms before and 134 ms after at the median, longer in 21 of 32 pairs, and during the retained content reads 6 ms and 5 ms. The 199 ms of the first set is therefore not attributed to a part, and the rest of the call is kept as it is: it runs the same code, its CPU time did not change, and its wall time moved within the spread that this load gives the Git subprocesses and file reads.

The replay is where the sequential walk's per-entry work now runs: source identities, source records, retention candidates, and fingerprint stamps. Before, that work ran while each call was waiting; now it runs after the last call returns, for 1,129 ms of wall time and 326 ms of CPU time at the median. The walk and the replay together still take 1,418 ms less at the median and 3,617 ms less at p95. All 64 runs gave the same five digests as the first set: sources, listings, file stamps, coverage, and sources skipped for budget. This set did not record the nested working trees.

The results are the same. All 64 runs gave the same digest of every source record, of the fingerprint's directory listings, nested working trees, and file stamps in insertion order, of the coverage, and of the sources skipped for budget.
