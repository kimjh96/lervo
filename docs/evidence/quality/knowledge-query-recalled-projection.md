# Measurements of a recalled projection in a query's lexical index

Status: `measured`
As of: 2026-12-19

This page records how [ADR-0843](../../decisions/knowledge/maintenance/preparation/0843-recall-a-keyed-sources-checked-projection-when-building-the-lexical-index.md) was measured. [The evidence](knowledge-query-recalled-projection.json) holds each run.

## Method

After is the CLI bundled from `79b4d2c65`, the change ADR-0843 records, on `b1b8d4fe2`. Before is the CLI bundled from `b1b8d4fe2`. The pull request rebases the change onto a later main; the rebase changes none of its lines except the code-convention review entry for `types.ts`, which records the merged file.

Both builds ran on one APFS clone of this repository at `3bc889f20`, which tracks 9,461 files, as the [ADR-0840 measurements](knowledge-query-evidence-apart.md) explain. Before each run, the clone's evidence state, the build's own query-preparation caches, and the build's own copy of the user state are restored, the user state copied once from the host's knowledge store before the runs. Each build ran twice before the pairs, from the same query-preparation caches, and the caches those runs left are what each of its runs restores.

Each run is one `lervo knowledge query` process under `nice -n 5`, answering the same query with `--json`. It reports the wall time, the process CPU time, whether it prepared the corpus again, and a digest of every field of every hit. Even pairs ran before first and odd pairs after first.

Twenty-four pairs ran on an unchanged repository and ended at 01:13 UTC on 2026-12-19. The one-minute load average was between 23.8 and 33.7 at each pair, on 10 cores.

## Results

The median is the mean of the two middle runs. The p95 is the nearest rank, which over 24 runs is the 23rd.

| Part      | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| --------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| CPU time  |   2,113 ms |  2,027 ms |   2,205 ms |  2,127 ms |    20 of 24 |                 −62.2 ms |
| Wall time |   2,319 ms |  2,399 ms |   3,403 ms |  3,427 ms |    10 of 24 |                +157.7 ms |

Every run gave the same answer digest, and no run failed. No run prepared the corpus again; every run reused the corpus ADR-0837 stores.

On an unchanged repository, the query uses about 62 ms less CPU time at the paired median, and CPU time is lower at p50 and p95. Wall time follows the load and is not a basis for a claim here.

## Where the time went

CPU profiles of single runs of each build, taken under the same load, show where the change acts. In before, `prepareSearchCorpus`, the canonical hashes it and the field cache computed, and `structuredClone` were inside the `LexicalV2SearchIndex` constructor. In after, `structuredClone` and the projection hashes are almost gone from the profile. What the constructor still spends goes mostly to checking the stored field analyses, every source's term frequencies, before reusing them, and to the corpus digest. Under this load a single profile's times vary by several times between runs, so this page states no profile figure as a cost.

## First query after upgrading

The field analysis build is now `lexical-v2-field-analysis-v3`, so the first query after upgrading analyzes every field again. Each build's first warm run started from the same caches, which before's own earlier runs had left, and prepared the corpus. Before could reuse its stored field analyses, and after, finding no v3 entry, analyzed every field. Before used 5,482 ms of CPU time and after 5,164 ms. That is one run of each under load: it shows no upgrade cost above the spread between runs, and it does not measure that cost.

## Limits

The built CLI was measured, not the installed CLI. One repository at one size was measured, under load from other work on the host. The 118 ms this change addresses was measured on the installed 0.102.7; the paired difference here is smaller, and this page does not account for the gap.
