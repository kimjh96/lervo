# Measurements of a query prepared from its own terms

Status: `measured`
As of: 2026-12-18

This page records how [ADR-0833](../../decisions/knowledge/maintenance/preparation/0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md) was measured. [The evidence](knowledge-query-remaining-preparation.json) holds each run.

## One query

Before and after are measured with the built packages at `fa0406f4f` and `097feb90e`, on two APFS clones of this repository at `fa0406f4f`, one per build. Each build ran the find replay below six times on its own clone first, so every cache entry a build can store there is one it wrote; reading the other build's sidecar entries would hide the change. The evidence records each run's wall time, query time, CPU time, involuntary context switches, resident memory, bytes written, and load average. Runs alternate between the builds under `nice -n 10`, one process per run, at load averages from 22.9 to 40.6. Each run prepares and answers `preparation cache` with a limit of 5. Medians, with p95:

| Case                | Runs per build | CPU time p50 and p95, before → after | User CPU p50, before → after | Wall time p50 and p95, before → after | Query time p50, before → after |
| ------------------- | -------------: | ------------------------------------ | ---------------------------- | ------------------------------------- | ------------------------------ |
| Nothing changed     |             12 | 5.31 s, 5.96 s → 4.39 s, 4.78 s      | 3.67 s → 3.02 s              | 21.3 s, 47.4 s → 15.7 s, 24.1 s       | 30 ms → 214 ms                 |
| One document edited |              8 | 4.96 s, 5.81 s → 4.40 s, 5.00 s      | 3.55 s → 3.06 s              | 16.8 s, 31.4 s → 14.1 s, 28.6 s       | 24 ms → 138 ms                 |

The change used less CPU time in all 12 pairs when nothing changed and in 7 of 8 after an edit, and less user CPU time in all 20. In the eighth pair the two builds used 5.00 s each. It finished first in 9 of 12 and 7 of 8. CPU time fell by 17 percent when nothing changed and by 11 percent after an edit. Wall time follows competing work: across the 40 runs it correlates at 0.67 with involuntary context switches and at 0.18 with the load average, so the lower wall times show less work more than a faster query under this load. Both builds write nothing when nothing changed and a median of 1.4 MB after an edit, and both return the same 5 hits. Resident memory medians are 269 MB and 279 MB when nothing changed, and 246 MB and 304 MB after an edit.

## Earlier candidate

An earlier candidate, `2b30957a3`, which assembled postings again on each search, was measured the same way at load averages from 18.2 to 47.7: CPU time 5.60 s → 4.34 s when nothing changed and 6.19 s → 4.65 s after an edit. The evidence keeps its summary.

## Many queries on one index

A caller that sends many queries to one index was measured with the find replay of `apps/cli/src/repository-health-prefetch.ts`. One process prepares the index with the product ranker, answers the subjects of the 40 most recent commits that touch files outside `docs/` and `.changes/`, with their paths, at a limit of 8, and then answers the same 40 again. That caller sends the 40 once per process, so its cost is preparation plus the first 40 queries; the second pass only shows whether postings and term sets are kept. Six runs of each build alternated under `nice -n 10`, at load averages from 25.7 to 35.6, on the same two clones. That harness stopped its query clock after the second pass, so the first pass is the CPU time of both passes less the second pass's. Review `pli_87ed4abd` measured four more pairs at load averages from 19.7 to 29.5 with a harness that stops the first pass's clock before the second pass. Medians:

| Part                                | Before, 6 pairs | After, 6 pairs | Before, 4 pairs | After, 4 pairs |
| ----------------------------------- | --------------: | -------------: | --------------: | -------------: |
| Preparation CPU                     |        5,662 ms |       4,611 ms |        5,765 ms |       4,585 ms |
| First 40 queries, CPU               |        3,370 ms |       4,120 ms |        3,229 ms |       4,073 ms |
| Same 40 queries again, CPU          |        3,320 ms |       3,383 ms |        3,160 ms |       3,137 ms |
| Preparation and first 40, CPU       |        9,032 ms |       8,731 ms |        9,036 ms |       8,658 ms |
| Slowest query of the first 40, wall |          578 ms |       1,376 ms |          448 ms |       1,177 ms |

All runs returned the same paths for all 40 queries. Preparation does about 1.1 s less work and the first 40 queries about 0.75 to 0.84 s more, so preparation and the first 40 take 301 ms and 378 ms less at the median. That margin is small: preparation and the first 40 took less in 5 of 6 pairs and in 3 of 4, and more in the other two, by 275 ms and 1,026 ms. The second pass is within 2 percent of before, which shows that postings and term sets are kept. Counted in one run after the change, the first 40 queries asked for 248 exact terms and 4 identifier terms. Single-term assembly read 11,975 fields per term and took 74 ms in all. The full build of exact postings ran after 52 terms, over 613,692 entries, in 222 ms, and of identifier postings in 18 ms. The 59 returned entries hold 2.0 million characters; their term sets cost about 0.12 s, estimated from 0.70 s for all 1,981 entries by share of characters. About 0.3 to 0.4 s of the increase is not attributed to a part. The slowest query is the one that runs the full build. A single query asks for 8 to 21 terms, below the 52 at which the full build runs, so it keeps the whole preparation saving.
