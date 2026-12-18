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

The rest of the call, its wall time less the walk's, took longer after the change in 22 of 32 pairs: 820 ms before and 1,019 ms after at the median, and 3,633 ms and 4,898 ms at p95. That part runs the same code in both builds. Its cause is not measured; the walk's steps stay in memory until the call returns, which is one candidate.

The results are the same. All 64 runs gave the same digest of every source record, of the fingerprint's directory listings, nested working trees, and file stamps in insertion order, of the coverage, and of the sources skipped for budget.
