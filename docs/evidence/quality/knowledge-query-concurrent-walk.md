# Measurements of a query walk made concurrent

Status: `measured`
As of: 2026-12-19

This page records how [ADR-0835](../../decisions/knowledge/maintenance/preparation/0835-walk-a-querys-repository-concurrently-in-recorded-order.md) was measured. [The evidence](knowledge-query-concurrent-walk.json) holds each run.

## Method

Before and after are the built `@lervo/repository-knowledge` package at `2e02e9df5` and the same package with this change, in one worktree. Both ran on one clone of this repository at `2e02e9df5` that shares the registered checkout's `.lervo` state, so every preparation cache is warm and nothing changed between runs. The clone holds 9,351 sources, and the fingerprint records 9,349 files.

Each run is one process under `nice -n 10`. It loads the project manifest, the knowledge policy, the generated paths, and the file read cache as a query does, then calls `readRepositoryKnowledgeSources` with a fingerprint recorder. A timer added to the measured copies of both builds, and not to the source, covers the walk alone: before, the recursive walk; after, the concurrent walk and the replay of its steps. The run also reports the wall time of the whole call and the CPU time of the process during it. Twelve pairs alternated between the builds at one-minute load averages of 32.2 before the runs and 31.7 after them.

## Results

Medians and p95; with 12 runs per build, p95 is the slowest run.

| Part                             | Before p50 | After p50 | Before p95 | After p95 |
| -------------------------------- | ---------: | --------: | ---------: | --------: |
| Walk, wall time                  |   4,238 ms |  2,100 ms |  13,928 ms |  4,531 ms |
| Whole call, wall time            |   5,237 ms |  3,031 ms |  15,561 ms |  6,198 ms |
| Process CPU time during the call |   1,137 ms |    799 ms |   1,413 ms |    855 ms |

The walk took less wall time and the call less CPU time in all 12 pairs. The CPU saving is not attributed by part. The change no longer resolves and relativizes each entry's path, and it compares names with one reused collator instead of `localeCompare`. The wall-time saving is listings and stats no longer waiting for each other.

The results are the same. All 24 runs gave the same digest of every source record, of the fingerprint's directory listings, nested working trees, and file stamps in insertion order, of the coverage, and of the sources skipped for budget.
