# Measurements of the check and the corpus read of an unchanged query

Status: `measured`
As of: 2026-12-28

This page records how [ADR-1043](../../decisions/knowledge/maintenance/preparation/1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md) was measured. [The evidence](knowledge-query-unchanged-check.json) holds each run of the built CLIs. The parts below are given as medians; their single runs were not kept.

## Method

After is the CLI bundled from `e1176d1d8`. Before is the CLI bundled from its parent, `58a509df9`. Merging the later commits of that branch changed source of the ids after an edit, not of the check, and was not measured again.

Two repositories were measured, each as an APFS clone per build with its own home folder:

- Large: this repository, with 11,097 tracked files in 861 directories. The check looks at 11,009 files and the corpus holds 2,207 entries.
- Small: the same repository with documents removed, with 9,437 tracked files in 861 directories. The check looks at 9,349 files and the corpus holds 550 entries.

Each run is one `lervo knowledge query --json` process under `nice -n 5`. Six queries took turns, and the build that ran first changed with each pair. Each build ran twice before its pairs. The host has 10 cores and ran other work throughout. The median is the mean of the two middle runs, and the p95 is the nearest rank.

## Where an unchanged query spent its time

Sixteen runs per size of the earlier build, medians as wall time and CPU time:

| Part                                |          Large |          Small |
| ----------------------------------- | -------------: | -------------: |
| Check the repository                | 424 and 334 ms | 247 and 298 ms |
| Read and decode the stored corpus   |   90 and 55 ms |   59 and 38 ms |
| Read the witness                    |   14 and 13 ms |     8 and 8 ms |
| Read what ranking keeps             |   11 and 13 ms |     3 and 3 ms |
| Build the entries                   |     7 and 8 ms |     2 and 3 ms |
| Check stored knowledge and evidence |     2 and 7 ms |   0.4 and 1 ms |

The check is the larger cost at both sizes, and it hardly falls with the number of documents, because the small repository has nearly as many files.

### Three ways to observe the files

Ten runs per way, medians as wall time and CPU time. "Promises" is the earlier build's way. "Callbacks" keeps the thread pool and makes no promise per file. "One thread" calls the synchronous functions.

| Part                        |       Promises |     Callbacks |   One thread |
| --------------------------- | -------------: | ------------: | -----------: |
| Large: list 861 directories |   19 and 59 ms |  15 and 55 ms | 33 and 33 ms |
| Large: stat 11,009 files    | 141 and 185 ms | 82 and 119 ms | 41 and 40 ms |
| Small: list 861 directories |   21 and 58 ms |  16 and 55 ms | 35 and 37 ms |
| Small: stat 9,349 files     | 128 and 166 ms |  63 and 99 ms | 37 and 35 ms |

Git's list of ignored paths took 60 to 90 ms of wall time once its index was refreshed, 214 ms before that, and about 2 ms of CPU time in this process.

When a freshly cloned tree was touched for the first time, in six runs per way under a load of about 24, one thread took about 116 ms of wall time and 104 to 125 ms of CPU time. Promises took about 78 ms and 204 to 308 ms.

### Reading the stored corpus

The large corpus is 64 shards of 22 MB. Decoding their text took 10 to 11 ms, and about 4 ms on small. Most of the rest is opening 64 files safely and hashing them.

| Shards read at once |       Large |       Small |
| ------------------- | ----------: | ----------: |
| 1, as now           | 34 to 42 ms | 20 to 24 ms |
| 4                   | 25 to 38 ms | 12 to 13 ms |
| 64                  | 22 to 28 ms |  9 to 13 ms |

These are wall times. Reading 64 at once used 48 to 56 ms of CPU time on large against 39 to 47 ms.

## Built CLIs

| Case             | Part      | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| ---------------- | --------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| Large, unchanged | CPU time  |     756 ms |    642 ms |     920 ms |    756 ms |    24 of 24 |                  −125 ms |
| Large, unchanged | Wall time |     423 ms |    406 ms |     682 ms |    564 ms |    19 of 24 |                   −37 ms |
| Small, unchanged | CPU time  |     576 ms |    460 ms |     658 ms |    506 ms |    24 of 24 |                  −119 ms |
| Small, unchanged | Wall time |     311 ms |    274 ms |     393 ms |    312 ms |    22 of 24 |                   −42 ms |
| Large, edited    | CPU time  |     846 ms |    698 ms |   1,084 ms |    853 ms |    12 of 12 |                  −137 ms |
| Large, edited    | Wall time |     520 ms |    470 ms |   1,029 ms |    970 ms |     8 of 12 |                   −38 ms |

The one-minute load average was 11.9 to 14.4 for large and unchanged, 9.2 to 11.6 for small, and 8.8 to 9.2 for edited, where a line was added to one document before each run. All 132 runs exited 0, and in all 60 pairs both builds gave the same digest.

## Limits

- The built CLI was measured, not the installed CLI. The 1 second target is a p95 of the installed CLI.
- No idle host was measured.
- Two sizes of one repository were measured. A repository of ten times as many files was not, and the check's time follows the number of files.
- A fresh clone was measured, not a disk whose metadata was out of memory, and no network disk.
