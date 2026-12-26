# Measurements of a query right after an edit

Status: `measured`
As of: 2026-12-26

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

## Limits

- The built CLI was measured, not the installed CLI.
- No idle host was measured.
- One edited document was measured. An added, removed, or renamed file is scanned in full, as before.
- Two sizes of one repository were measured. Their files outside `docs` are nearly the same.
