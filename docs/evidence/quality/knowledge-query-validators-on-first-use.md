# Measurements of loading schema validators on first use

Status: `measured`
As of: 2026-12-19

This page records how [ADR-0844](../../decisions/execution/verification/0844-load-each-schema-validator-on-first-use.md) was measured. [The evidence](knowledge-query-validators-on-first-use.json) holds each run.

## Method

After is the CLI bundled from `ad9127d05`, the change ADR-0844 records, on `3f9c1d09a`. Before is the CLI bundled from `3f9c1d09a`.

Both builds ran on one APFS clone of this repository at `3bc889f20`, which tracks 9,461 files, as the [ADR-0840 measurements](knowledge-query-evidence-apart.md) explain. Before each run, the clone's evidence state, the build's own query-preparation caches, and the build's own copy of the user state are restored. Each build ran twice before the pairs, and the caches those runs left are what each of its runs restores.

Each run is one `lervo knowledge query` process under `nice -n 5`, answering the same query with `--json`. It reports the wall time, the process CPU time, whether it prepared the corpus again, and a digest of every field of every hit. Even pairs ran before first and odd pairs after first.

Twenty-four pairs ran on an unchanged repository and ended at 01:55 UTC on 2026-12-19. The one-minute load average was between 16.5 and 27.9 at each pair, on 10 cores.

## What a query loads

Two more runs of each build recorded every runtime member the process required. Before required `repository-runtime-validators.cjs`, the complete map, in both runs. After required twelve members, the same twelve in both runs, among them `repository-runtime-validator-verificationSuite.cjs`, the schema that made before load the complete map.

## Results

The median is the mean of the two middle runs. The p95 is the nearest rank, which over 24 runs is the 23rd.

| Part      | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| --------- | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| CPU time  |   1,967 ms |  1,925 ms |   2,078 ms |  2,009 ms |    18 of 24 |                 −57.1 ms |
| Wall time |   1,776 ms |  1,733 ms |   3,396 ms |  2,963 ms |    12 of 24 |                  +7.7 ms |

Every run gave the same answer digest, and no run failed. No run prepared the corpus again.

On an unchanged repository, the query uses about 57 ms less CPU time at the paired median, and CPU time is lower at p50 and p95. Wall time follows the load and is not a basis for a claim here.

## Loading alone

A fresh Node process required the members a query loads and reported its own CPU time, eight times for each build. Before required the complete map; after required the twelve members.

| Compile cache                    | Before median | After median |
| -------------------------------- | ------------: | -----------: |
| Off                              |      130.2 ms |      16.7 ms |
| On, after one run that filled it |       76.0 ms |       8.5 ms |

The CLI turns the compile cache on, so the second row is the case a repeated query meets. Its difference, about 67 ms, agrees with the paired query difference above.

## Limits

The built CLI was measured, not the installed CLI. One repository at one size was measured, under load from other work on the host. The 190 to 213 ms `pli_ca3a92cf` records was measured on the installed 0.102.7. The loading-alone runs show the compile cache lowers the complete map's cost to about 76 ms; whether the installed CLI's compile cache was in use when that record was made is unknown.
