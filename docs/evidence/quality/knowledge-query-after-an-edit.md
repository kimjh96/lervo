# Measurements of a query right after an edit

Status: `measured`
As of: 2026-12-27

This page records how [ADR-0990](../../decisions/knowledge/maintenance/preparation/0990-prepare-only-what-an-edit-changed.md) was measured. [The evidence](knowledge-query-after-an-edit.json) holds each run.

## Method

Before is the CLI bundled from `21091a5c2`, which holds [ADR-0988](../../decisions/knowledge/maintenance/preparation/0988-search-a-stored-inverted-index.md). After is the CLI bundled from `495e5268c`.

The two repositories, their sizes, and the six queries are those of [the ADR-0988 measurements](knowledge-query-stored-index.md): full has 10,493 tracked files, 2,205 of them under `docs`, and small has 8,801 and 518. Each build has its own clone and home folder. Each run is one `lervo knowledge query --json` process under `nice -n 5`. Even pairs ran before first and odd pairs after first. Each build ran twice on unedited files before its pairs.

The median is the mean of the two middle runs. The p95 is the nearest rank.

## Right after one edited document

A line was added to one document, and the query started at once. Sixteen pairs per size ran under a load of 22.8 to 30.4 for full and 26.8 to 31.5 for small, on 10 cores.

| Size  | Part      | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| ----- | --------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Full  | CPU time  |   2,515 ms |    960 ms |   2,686 ms |  1,124 ms |    16 of 16 |                −1,506 ms |
| Small | CPU time  |   1,886 ms |    772 ms |   2,236 ms |    860 ms |    16 of 16 |                −1,110 ms |
| Full  | Wall time |   3,423 ms |  1,211 ms |  10,949 ms |  3,274 ms |    16 of 16 |                −2,426 ms |
| Small | Wall time |   2,560 ms |    723 ms |   6,245 ms |  1,390 ms |    16 of 16 |                −1,775 ms |

All 64 runs exited 0, and in all 32 pairs both builds gave the same digest.

The CPU p50 of full is 188 ms above small, where it was 629 ms above it. The growth is smaller and not zero.

Four pairs on full ran earlier under a load of 13.4 to 16.7. CPU p50 fell from 2,184 to 868 ms and wall p50 from 2,180 to 688 ms; the highest wall time was 2,384 ms before and 758 ms after. Four runs of a built CLI do not show whether the 1 second target is met: that target is a p95 of the installed CLI, which was not measured.

## Right after many edited files

Added on 2026-12-27, when a stopped patch began to keep the files it finished and the bound of 100 edited files went away. Before is the CLI bundled from `61fcc099c`, which scans in full above 100 files. After is the bundle of the change on it. The repository is this one at `61fcc099c`, with 10,989 tracked files. A comment line was added to each edited file, spread evenly over the Markdown and TypeScript files under `docs`, `packages`, and `apps`. The rest of the method is the one above. The edits of a case stay in place for the next pair and the next case.

Six pairs per case ran under a load of 26.1 to 45.1. With six runs the highest one stands in place of a p95.

| Edited files        | Part      | Before p50 | After p50 | Before highest | After highest | Pairs lower | Paired median difference |
| ------------------- | --------- | ---------: | --------: | -------------: | ------------: | ----------: | -----------------------: |
| 1                   | CPU time  |   1,173 ms |  1,166 ms |       1,178 ms |      1,246 ms |      2 of 6 |                   +14 ms |
| 1                   | Wall time |   1,416 ms |  1,545 ms |       1,582 ms |      2,345 ms |      2 of 6 |                  +263 ms |
| 150                 | CPU time  |   3,656 ms |  1,711 ms |       3,814 ms |      1,881 ms |      6 of 6 |                −1,905 ms |
| 150                 | Wall time |   5,318 ms |  2,775 ms |       6,594 ms |      3,394 ms |      6 of 6 |                −2,967 ms |
| 1,000 ordinary      | CPU time  |   4,635 ms |  3,304 ms |       4,854 ms |      3,638 ms |      6 of 6 |                −1,316 ms |
| 1,000 ordinary      | Wall time |   7,725 ms |  5,515 ms |      13,977 ms |     10,810 ms |      6 of 6 |                −2,717 ms |
| 1,000, one excluded | CPU time  |   4,678 ms |  4,908 ms |       5,402 ms |      5,608 ms |      2 of 6 |                  +182 ms |
| 1,000, one excluded | Wall time |   8,429 ms |  9,584 ms |      16,196 ms |     12,261 ms |      3 of 6 |                   +34 ms |

All 48 runs exited 0, and in all 24 pairs both builds gave the same digest.

- With 150 and with 1,000 ordinary files, the query is patched and uses less CPU time in every pair.
- The 1,000 files of the last case hold one that a scan leaves out by its name, `packages/design-tokens/test/design-tokens.test.ts`. Both builds then scan in full, and no saving is shown. In an earlier build of the change the patch read files before it met that one, and used more CPU time than before in 6 of 6 pairs; the evidence holds those runs as `earlierBuildThousandWithExcluded`.
- With one edited file no difference is shown beyond the spread of the runs.

## Unchanged repository

Eight pairs per size ran under a load of 14.3 to 16.1, to see whether the change costs anything when nothing was edited.

| Size  | Part      | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| ----- | --------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Full  | CPU time  |     693 ms |    709 ms |     800 ms |    759 ms |      4 of 8 |                     0 ms |
| Small | CPU time  |     562 ms |    584 ms |     643 ms |    633 ms |      2 of 8 |                   +12 ms |
| Full  | Wall time |     398 ms |    427 ms |     812 ms |    499 ms |      4 of 8 |                     0 ms |
| Small | Wall time |     327 ms |    320 ms |     513 ms |    423 ms |      4 of 8 |                    −1 ms |

No difference is shown beyond the spread of the runs.

## When no corpus is stored

A first set of 12 pairs per size edited the document before the warm-up runs too. A file edited less than two seconds before a query stores nothing, so the new build never had a corpus to patch and scanned in full each time. It then used more CPU time than before: 75 ms more on full and 82 ms more on small at the paired median, higher in 10 of 12 pairs each. That is the cost of making the index when it is then not stored. It is paid until a query runs on files that have been still for two seconds.

## Shorter loops

On 2026-12-27 the work that follows the repository was made shorter, as ADR-0990 describes. Before is the CLI bundled from `fbae62496`; after is the one bundled from this change on `b619ee7c2`. The two differ by the merges between those revisions too. Full is `fbae62496`, about 10,990 tracked files; small is the same without three of four documents under `docs`, about 9,350. Three queries took turns, twelve pairs per size and case, under a load of 24.8 to 42.2 on 10 cores. Instructions are what macOS counts as retired for the process; they move less with the load than time does. [Each run](knowledge-query-after-an-edit-loops.json) is kept.

| Case      | Size  | Part         | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| --------- | ----- | ------------ | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Edited    | Full  | Instructions |    7,320 M |   6,413 M |    7,468 M |   6,586 M |    12 of 12 |                   −891 M |
| Edited    | Small | Instructions |    6,423 M |   5,665 M |    6,548 M |   5,872 M |    12 of 12 |                   −767 M |
| Edited    | Full  | CPU time     |   1,050 ms |  1,030 ms |   1,220 ms |  1,250 ms |     6 of 12 |                   −25 ms |
| Edited    | Small | CPU time     |   1,120 ms |    975 ms |   1,230 ms |  1,040 ms |    12 of 12 |                  −150 ms |
| Edited    | Full  | Wall time    |   1,296 ms |  1,085 ms |   1,705 ms |  1,899 ms |     9 of 12 |                  −210 ms |
| Edited    | Small | Wall time    |   1,423 ms |  1,065 ms |   2,159 ms |  1,888 ms |    10 of 12 |                  −248 ms |
| Unchanged | Full  | Instructions |    6,526 M |   6,079 M |    6,784 M |   6,243 M |    12 of 12 |                   −494 M |
| Unchanged | Small | Instructions |    5,733 M |   5,298 M |    5,893 M |   5,484 M |    12 of 12 |                   −424 M |

All 96 runs exited 0, and both builds gave the same answer in all 48 pairs.

- **The cost still grows with the repository.** After an edit, full takes 748 M instructions more than small, where it took 898 M more. Without an edit the difference is 781 M, so what grows is the part every query pays, not the edit.
- **CPU time on full shows no difference beyond its spread.**
- These runs do not judge the 1 second target, which is a p95 of the installed CLI. The built CLI ended within 1 second after an edit in 4 of 12 runs on full and 4 of 12 on small; `pli_46361bff` stays open until the installed CLI is measured.
- What still grows, from CPU profiles of six queries per size: hashing (10 ms more on full), collecting garbage (7 ms), and reading the caches (6 ms). No other function adds more than 3 ms.

## Limits

- The built CLI was measured, not the installed CLI.
- No idle host was measured.
- Edits of 1, 150, and 1,000 files were measured. An added, removed, or renamed file is scanned in full, as before.
- Two sizes of one repository were measured. Their files outside `docs` are nearly the same.
