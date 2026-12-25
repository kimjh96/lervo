# Measurements of a reused prepared corpus

Status: `measured`
As of: 2026-12-19

This page records how [ADR-0837](../../decisions/knowledge/maintenance/preparation/0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md) was measured. [The evidence](knowledge-query-prepared-corpus.json) holds each run.

## Method

Before is the built `@lervo/repository-knowledge` package at `9867700cc`. After is the same package at `b3c296f60`, the change ADR-0837 records before the read recorder's clock was injected. It differs from the merged change in where the recorder reads the time, in moving the Git revision's scan input into `gitRevisionScanInput`, in formatting and comments, and in what `main` merged after `9867700cc`. None of these changes what a query reads or answers.

Each build ran on its own APFS clone of this repository at `2e02e9df5`, with that build's own warm preparation caches. The clone tracks 9,398 files, and the fingerprint records 9,349. The stored corpus holds 1,981 entries in 16 MB, and its witness, 2.7 MB, records reads of 2,003 files and 265 directories.

Each run is one process under `nice -n 10`. It prepares with the product ranker and answers `preparation cache` with a limit of 5. It reports the wall time and the process CPU time of the preparation and of the answer, the resident memory at the end, and a digest of the answer. Odd pairs ran the after build first and even pairs the before build first.

There are two cases, each over 16 pairs:

- **Nothing changed:** the query runs again on the unchanged clone.
- **One document edited:** each run first appends one line to `docs/specifications/execution/state-lifecycle.md`.

The edited case ran from 17:43 to 17:46 UTC on 2026-12-18 and the unchanged case from 17:46 to 17:48. One-minute load averages were 11.5 to 18.8 during the edited case and 13.0 to 16.1 during the unchanged case.

## Results

The median is the mean of the two middle runs. The p95 is the nearest rank, which over 16 runs is the largest. Medians are rounded to the millisecond.

| Case and part                    | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| -------------------------------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Nothing changed, wall time       |   3,960 ms |  1,879 ms |  11,363 ms |  3,268 ms |    16 of 16 |                −2,193 ms |
| Nothing changed, CPU time        |   2,934 ms |    883 ms |   3,906 ms |  1,031 ms |    16 of 16 |                −2,034 ms |
| Nothing changed, answer          |      57 ms |     57 ms |     150 ms |    235 ms |     6 of 16 |                    +2 ms |
| Nothing changed, resident MB     |        384 |       290 |        409 |       370 |    15 of 16 |                      −70 |
| One document edited, wall time   |   4,706 ms |  5,137 ms |  14,778 ms |  9,717 ms |     9 of 16 |                   −47 ms |
| One document edited, CPU time    |   3,117 ms |  3,337 ms |   4,363 ms |  3,976 ms |     4 of 16 |                  +182 ms |
| One document edited, answer      |      56 ms |     54 ms |     133 ms |     99 ms |     7 of 16 |                    +5 ms |
| One document edited, resident MB |        407 |       399 |        452 |       453 |    10 of 16 |                       −3 |

The answer is the time to answer after preparation. All 64 runs gave the same answer digest. No run failed.

On an unchanged repository the query reuses the corpus, and the wall and CPU times fall by about two thirds. After an edit the query still prepares the whole corpus. It spends 182 ms more CPU time at the paired median, and its wall time does not differ beyond the spread this load gives. ADR-0837 accepts that cost until `pli_6dcbd9c3` prepares only the documents the edit touched.

## Where the time goes

Eight more runs of the after build in each case timed each part in separate processes. In the edited case each run waited 3 s after the edit, so the edit was past the racy window. [The evidence](knowledge-query-prepared-corpus.json) holds each run under `attribution`.

| Part, at the median of 8 runs               | Wall time | CPU time |
| ------------------------------------------- | --------: | -------: |
| **Nothing changed**                         |           |          |
| Module loading                              |    294 ms |        — |
| Witness read                                |      9 ms |    17 ms |
| Stored-knowledge and publication read check |     16 ms |    48 ms |
| Fingerprint check                           |    693 ms |   235 ms |
| Corpus read                                 |     28 ms |    31 ms |
| Ranker cache read                           |    106 ms |   142 ms |
| Ranker field preparation                    |     98 ms |   137 ms |
| **One document edited**                     |           |          |
| Reuse check, which finds the edit           |  1,949 ms |   345 ms |
| Preparation                                 |  1,997 ms | 2,009 ms |
| Ranker cache read                           |    248 ms |   171 ms |
| Ranker field preparation                    |    153 ms |   192 ms |
| Preparation cache write                     |    318 ms |   171 ms |
| Stored corpus read before the write         |     75 ms |    46 ms |
| Corpus entry write                          |     60 ms |    27 ms |
| Witness write                               |     18 ms |     9 ms |

On an unchanged repository the fingerprint check is the largest part. Most of it is waiting for its Git status process. The ranker field preparation stays, for the measured reason ADR-0837 gives.

## The replay ADR-0833 left to measure again

ADR-0833 left its lazy postings to be measured again once the corpus was reused. Its measure is the CPU time of one process that prepares and then answers the 40 find replay cases of `apps/cli/src/repository-health-prefetch.ts` twice, at a limit of 8. Before is `fa0406f4f`, before ADR-0833. After is `20b02d798`, the first candidate of ADR-0837 on `8822995f5`. It differs from `b3c296f60` in a missed check's path and in what `main` merged between `8822995f5` and `9867700cc`. The 12 alternating pairs ran at one-minute load averages from 18.6 to 39.1. The JSON also keeps one run outside the pairs, labeled `main` as pair 0, at a load average of 34.6. The JSON does not record which commit it ran. It gave the same answers and is in no figure below.

| Part                                 | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| ------------------------------------ | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Preparation and first pass, CPU time |   8,491 ms |  4,938 ms |  13,205 ms |  6,605 ms |    12 of 12 |                −3,550 ms |
| First pass, CPU time                 |   3,338 ms |  4,066 ms |   4,170 ms |  5,473 ms |     0 of 12 |                  +796 ms |
| Second pass, CPU time                |   3,239 ms |  3,246 ms |   4,038 ms |  4,130 ms |     5 of 12 |                   +48 ms |

All 12 pairs gave the same answers, and each second pass gave the same answers as its first. The first pass costs more because the reused corpus carries no postings or term sets, so the first queries build them. The whole measure still falls by 3,550 ms at the paired median, so the postings stay lazy.

## Earlier rounds

Two earlier rounds measured candidates against `8822995f5`. The first candidate, `20b02d798`, ran its reuse check and then walked the repository again to prepare. Over 16 edited pairs it took 2,644 ms more wall time and 415 ms more CPU time at the paired median. ADR-0837 therefore shares what the check observed with the scan. With that change, `735f42ac9` took 754 ms more wall time and 266 ms more CPU time over 16 edited pairs. The results above measure the same change on `9867700cc`: `b3c296f60` differs from `735f42ac9` only in what `main` merged between the two bases. The edited case still pays for reading and storing the corpus, timed in the section above. Both rounds are under `earlierRounds` in [the evidence](knowledge-query-prepared-corpus.json).

## Limits

The built packages were measured, not the installed CLI. One repository at one size was measured. The p95 over 16 or 12 runs is the largest run, so one slow run sets it. The 1 second target is not met: on an unchanged repository the query takes 1.9 s of wall time at the median. `pli_f741316a` takes up the fingerprint check and module loading.
