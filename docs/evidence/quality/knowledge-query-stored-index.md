# Measurements of a query over a stored inverted index

Status: `measured`
As of: 2026-12-27

This page records how [ADR-0988](../../decisions/knowledge/maintenance/preparation/0988-search-a-stored-inverted-index.md) was measured. [The evidence](knowledge-query-stored-index.json) holds each run.

## Method

After is the CLI bundled from `0108b9441`. Before is the CLI bundled from the same tree with the search code of its base, `9c4e6d76b`.

Two repositories were measured, each as an APFS clone per build with its own home folder, so no run read or wrote the host's Lervo state:

- Full: this repository at `84e6a7d2f`, with 10,493 tracked files, 2,205 of them under `docs`.
- Small: the same repository with about three of four Markdown documents outside its entry documents removed, with 8,801 tracked files, 518 of them under `docs`.

Each run is one `lervo knowledge query --json` process under `nice -n 5`. It reports wall time, the CPU time of the process and its children, and a digest of its hits. Six queries, five in English and one in Korean, took turns. Even pairs ran before first and odd pairs after first. Each build ran twice before its pairs. The host has 10 cores and ran other work throughout.

The median is the mean of the two middle runs. The p95 is the nearest rank.

## Unchanged repository

Twenty-four pairs per size ended at 00:50 UTC on 2026-12-26. The one-minute load average was 23.7 to 42.7 for full and 37.8 to 50.5 for small.

| Size  | Part      | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| ----- | --------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Full  | CPU time  |   1,217 ms |    896 ms |   1,528 ms |    957 ms |    24 of 24 |                  −342 ms |
| Small | CPU time  |     988 ms |    826 ms |   1,066 ms |    881 ms |    24 of 24 |                  −166 ms |
| Full  | Wall time |   1,186 ms |    803 ms |  10,395 ms |  4,045 ms |    18 of 24 |                  −520 ms |
| Small | Wall time |   3,367 ms |  1,977 ms |   9,966 ms |  5,830 ms |    19 of 24 |                  −580 ms |

All 96 runs exited 0, and in all 48 pairs both builds gave the same digest.

The CPU p50 of full is 70 ms above small, where it was 229 ms above it. The remaining growth is not zero.

Wall time follows the load: its p95 stays far above the 1 second target in both builds. The two sizes ran one after the other under different loads, so their wall times are not compared with each other.

An earlier set of 12 pairs per size, under a load of 21 to 26, showed the same direction with higher CPU times: full 2,100 to 1,621 ms and small 1,480 to 1,318 ms at p50, lower in all 24 pairs, with 24 equal digests. Why the same builds used more CPU time in that set is not known. The size difference there fell from 620 to 303 ms.

## Right after one edited document

Eight pairs per size ran, each run after a line was added to one document, under a load of 34 to 63.

| Size  | Part     | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| ----- | -------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Full  | CPU time |   4,076 ms |  3,524 ms |   4,455 ms |  4,340 ms |      6 of 8 |                  −488 ms |
| Small | CPU time |   3,461 ms |  3,126 ms |   4,189 ms |  3,648 ms |      7 of 8 |                  −237 ms |

Wall time at p50 was 17,716 and 11,406 ms for full, and 20,960 and 15,334 ms for small.

Four of the 32 runs ended with exit 3 and no hits after 34 to 38 seconds; both builds were affected, and so was one of the runs before the pairs. The tables include these runs. The other 12 pairs gave equal digests. In small, the edited document had been removed, so its runs created the file and then grew it.

One edited document therefore still costs about 2 seconds more CPU time than an unchanged repository, in either build. In a CPU profile that time is the repository scan, its snapshot ids, reading and preparing the sources, and checking the scan's fingerprint. ADR-0988 does not change those parts.

## First query

The first query of a new clone, with no stored preparation, used 12,945 ms of CPU time before and 12,955 ms after on full, and 11,111 ms and 9,372 ms on small. That is one run each and shows only that no large cost was added.

## Installed

The installed CLI ran the same six queries, two passes one after another, in the host's own checkout of this repository. These six queries are not the six of the pairs above. A set is 12 runs. Each run is one process, timed from its start to its end. ADR-0988 shipped in 0.106.4.

| Installed build | Runs | Load average | Wall p50 | Wall p95 | Wall max |  CPU p50 |  CPU p95 | Under 1 second |
| --------------- | ---: | -----------: | -------: | -------: | -------: | -------: | -------: | -------------: |
| 0.105.20 before |   12 | 14.7 to 16.1 | 1,460 ms | 2,160 ms | 2,160 ms | 1,655 ms | 2,030 ms |        1 of 12 |
| 0.106.4 loaded  |   24 | 20.1 to 24.6 |   840 ms | 1,180 ms | 1,490 ms | 1,350 ms | 1,610 ms |       18 of 24 |
| 0.106.5 idle    |   24 |   2.3 to 2.8 |   525 ms |   610 ms |   630 ms |   930 ms | 1,090 ms |       24 of 24 |

All 60 runs exited 0 and completed their retrieval.

- On an idle host the query meets the 1 second target at p95.
- Under load it does not: p95 is 180 ms above the target, though the load was higher than in the set before.
- No idle set was measured before the change, so the idle row has no before.
- The sets ran on 2026-12-26 and 2026-12-27, and other changes shipped between these builds. The difference is that of the builds, not of ADR-0988 alone.

## Limits

- The pairs, the edited-document runs, and the first query measured the built CLI under load. Only the runs under "Installed" measured the installed CLI, and only they include an idle host.
- No installed run followed an edit, so the cost right after one is known only for the built CLI.
- Two sizes of one repository were measured. Their files outside `docs` are nearly the same, so the pairs show how cost follows the documents, not every tracked file.
