# Measurements of the reuse check, the stored index, and the group ids together

Status: `measured`
As of: 2026-12-28

[ADR-1042](../../decisions/knowledge/maintenance/preparation/1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md), [ADR-1043](../../decisions/knowledge/maintenance/preparation/1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md), and the shorter loops of [ADR-0990](../../decisions/knowledge/maintenance/preparation/0990-prepare-only-what-an-edit-changed.md) were each measured alone. This page measures them together. [The evidence](knowledge-query-combined-changes.json) holds each run.

## Method

Before is the CLI built from `5457e58b42`, without these changes. Combined is the one built from `7c83e7a6bd`, with all of them. Final is `679e104365` with the change this measurement led to, which stores shards without forcing them to the disk ([ADR-0831](../../decisions/knowledge/maintenance/preparation/0831-store-query-preparation-caches-as-keyed-shards.md)).

Large is this repository at `58a509df94`: 11,097 tracked files, 2,266 of them under `docs`. Small is a copy with 9,437 and 606. Each build has its own clone and home folder. Each run is one `lervo knowledge query --json` process under `nice -n 5`, and the two builds of a pair took turns going first. Unchanged means no edit. Edited means a line was added to `docs/architecture/system.md` just before the query. Added means a new document was written before the first pair and a line was added to it before each later one.

The median is the mean of the two middle runs. The p95 is the nearest rank.

## Combined against before

| Case             | Load         | Part      | Before p50 | Combined p50 | Before p95 | Combined p95 | Pairs lower | Paired median difference |
| ---------------- | ------------ | --------- | ---------: | -----------: | ---------: | -----------: | ----------: | -----------------------: |
| Unchanged, large | 16.7 to 18.9 | CPU time  |     890 ms |       707 ms |   1,010 ms |       821 ms |    24 of 24 |                  −174 ms |
| Unchanged, large | 16.7 to 18.9 | Wall time |     548 ms |       476 ms |     868 ms |       822 ms |    20 of 24 |                   −70 ms |
| Unchanged, small | 16.8 to 19.6 | CPU time  |     769 ms |       662 ms |     849 ms |       708 ms |    24 of 24 |                  −125 ms |
| Unchanged, small | 16.8 to 19.6 | Wall time |     626 ms |       586 ms |     942 ms |       796 ms |    16 of 24 |                   −64 ms |
| Edited, large    | 18.3 to 20.0 | CPU time  |   1,093 ms |       906 ms |   1,141 ms |       986 ms |    16 of 16 |                  −178 ms |
| Edited, large    | 18.3 to 20.0 | Wall time |   1,064 ms |       930 ms |   2,254 ms |     1,979 ms |    12 of 16 |                  −111 ms |
| Added, small     | 12.5 to 18.4 | CPU time  |   2,185 ms |     2,133 ms |   2,362 ms |     2,416 ms |     9 of 16 |                   −35 ms |
| Added, small     | 12.5 to 18.4 | Wall time |   2,439 ms |     3,357 ms |   3,317 ms |     5,464 ms |     1 of 16 |                  +522 ms |

An added document is scanned in full. The combined build used no more CPU time for it and still took longer in 15 of 16 pairs. An earlier set of the same case gave +603 ms, longer in 12 of 16.

## Why an added document took longer

The group ids store the scan index as up to 64 shards where one file held it before. Each shard was forced to the disk before the next one was written. Two runs of each build on small, after a document was added, counted those calls:

| Build    | Calls that force a file to the disk |   Time in them | Cache files written |
| -------- | ----------------------------------: | -------------: | ------------------: |
| Before   |                           13 and 10 | 101 and 105 ms |         200 and 200 |
| Combined |                           71 and 71 | 477 and 457 ms |         261 and 261 |
| Final    |                             0 and 0 |     0 and 0 ms |         261 and 260 |

## Final against before

| Case          | Load         | Part      | Before p50 | Final p50 | Before p95 | Final p95 | Pairs lower | Paired median difference |
| ------------- | ------------ | --------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Edited, large | 30.6 to 33.1 | CPU time  |   1,086 ms |    906 ms |   1,190 ms |    970 ms |    16 of 16 |                  −183 ms |
| Edited, large | 30.6 to 33.1 | Wall time |   1,291 ms |  1,296 ms |   1,880 ms |  1,747 ms |    11 of 16 |                   −87 ms |
| Edited, small | 29.1 to 32.5 | CPU time  |     867 ms |    769 ms |     923 ms |    852 ms |    16 of 16 |                  −107 ms |
| Edited, small | 29.1 to 32.5 | Wall time |   1,011 ms |  1,022 ms |   2,350 ms |  1,894 ms |    11 of 16 |                   −66 ms |
| Added, large  | 30.7 to 42.3 | CPU time  |   2,708 ms |  2,659 ms |   4,050 ms |  4,484 ms |    12 of 16 |                   −88 ms |
| Added, large  | 30.7 to 42.3 | Wall time |   3,611 ms |  3,831 ms |  18,841 ms | 25,988 ms |     8 of 16 |                  +110 ms |
| Added, small  | 21.7 to 32.5 | CPU time  |   2,386 ms |  2,315 ms |   2,574 ms |  2,492 ms |    11 of 16 |                  −154 ms |
| Added, small  | 21.7 to 32.5 | Wall time |   4,517 ms |  4,120 ms |   7,201 ms |  7,541 ms |     9 of 16 |                  −232 ms |

- An edited document costs less CPU time in every pair at both sizes. Its wall time is lower in 11 of 16 pairs at each size, with medians about equal.
- With an added document no difference in wall time is shown beyond the spread of the runs. The slowdown of the combined build is not seen.

All 392 runs exited 0, warm-up runs included, and in all 176 pairs both builds gave the same digest.

## Limits

- Built CLIs were measured, not the installed CLI. The 1 second target is a p95 of the installed CLI and is not judged here.
- The load came from other agents at work and was higher for final than for combined. The two tables cannot be compared with each other, and final was not run against combined.
- An added document on large was not measured with the combined build.
- Final was not measured on an unchanged repository, where it stores nothing.
- An earlier set of edits on small, `smallEdited` under `combinedRuns`, took about twice the CPU time of the later one in both builds. Its cause was not looked for, so the first table leaves it out. In it combined was lower in 16 of 16 pairs in CPU time and 14 of 16 in wall time.
