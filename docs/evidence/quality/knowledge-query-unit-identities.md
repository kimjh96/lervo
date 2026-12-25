# Measurements of unit identities in a query's source-unit cache

Status: `measured`
As of: 2026-12-19

This page records how [ADR-0842](../../decisions/knowledge/maintenance/preparation/0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md) was measured. [The evidence](knowledge-query-unit-identities.json) holds each run.

## Method

After is the CLI bundled from `d9fdfa24d`, the change ADR-0842 records. Later commits change only comments, tests, documents, and the release intent. Before is the CLI bundled from `5dc339738`, main before ADR-0842.

Both builds ran on one APFS clone of this repository, which tracks 9,461 files, as the [ADR-0840 measurements](knowledge-query-evidence-apart.md) explain. Before each run, the clone's evidence state, the build's own query-preparation caches, and the build's own copy of the user state are restored. Each build ran twice before the pairs, and the caches those runs left are what each run restores.

Each round restores both builds in turn. For each build, it appends one line to `docs/roadmap/knowledge/maintenance-recovery-and-speed.md`, the same bytes for both builds in the round, waits 3 seconds so the edit is outside the racy stamp window, and runs the query twice:

- **Edited.** The first run, which sees the edit.
- **Unchanged.** The second run, which sees what the first left.

Each run is one `lervo knowledge query` process under `nice -n 5`, answering the same query with `--json`. It reports the wall time, the process CPU time, whether it prepared the corpus again, and a digest of every field of every hit. Even rounds ran before first and odd rounds after first.

Twelve rounds ran from 23:28 to 23:36 UTC on 2026-12-18. The one-minute load average was between 17.3 and 35.9 at each run.

## Results

The median is the mean of the two middle runs. The p95 is the nearest rank, which over 12 runs is the largest.

| Case and part        | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| -------------------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Edited, CPU time     |   4,185 ms |  3,810 ms |   4,533 ms |  4,024 ms |    11 of 12 |                −333.5 ms |
| Edited, wall time    |   7,532 ms |  6,733 ms |  20,842 ms | 10,944 ms |     8 of 12 |              −1,302.3 ms |
| Unchanged, CPU time  |   1,868 ms |  1,841 ms |   2,050 ms |  2,047 ms |     7 of 12 |                  −5.2 ms |
| Unchanged, wall time |   2,968 ms |  2,444 ms |   8,904 ms |  3,676 ms |     6 of 12 |                 −36.9 ms |

Each round's edit gave a different answer digest, and within each round all four runs gave the same one, 12 digests in all. No run failed. Both builds prepared the corpus again in 12 of 12 edited runs and in none of the unchanged runs.

After an edit, the query uses about 0.33 s less CPU time at the paired median, and edited CPU time is lower at p50 and p95. Wall time follows the load and is not a basis for a claim here. On an unchanged repository the builds differ by −5.2 ms of CPU time at the paired median, within the spread between rounds; this change does not touch that path, which reads no source-units shard.

## Cache size

After the warm runs, the `source-units` shards held 49,014,754 bytes for before and 14,728,061 bytes for after, 64 shards each. In single-process microbenchmarks of the same shards, run before the pairs, deserializing them took 161 to 169 ms for before and 35 to 45 ms for after, and sorting the scan's about 174,000 units took 181 to 224 ms with `localeCompare` and 90 to 187 ms by code units.

## Limits

The built CLI was measured, not the installed CLI. One repository at one size was measured. The first query after upgrading extracts every source again: after's first warm run used 14,765 ms of CPU time, where before's, whose caches already held its schema, used 5,613 ms.
