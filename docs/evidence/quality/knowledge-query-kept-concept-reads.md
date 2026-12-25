# Measurements of kept concept and publication reads

Status: `measured`
As of: 2026-12-19

This page records how [ADR-0839](../../decisions/knowledge/maintenance/preparation/0839-keep-a-querys-concept-and-publication-reads-across-edits.md) was measured. [The evidence](knowledge-query-kept-concept-reads.json) holds each run.

## Method

After is the built `@lervo/repository-knowledge` package from the change ADR-0839 records, on `47ab1a751`, built from the working tree before it was committed. Each case compares it with the build its follow-up names:

- **One document edited** against `a4b7e185f`, before ADR-0837. ADR-0837 accepted a higher CPU time after an edit until a query after an edit cost no more than before it.
- **Nothing changed** against `47ab1a751`, ADR-0837, because an unchanged query must not cost more than it does with ADR-0837.

Each build ran on its own APFS clone of this repository at `a4b7e185f`, with that build's own warm preparation caches. The clone tracks 9,441 files. The after build's stored corpus holds 1,998 records in 19 MB, and its witness 2.8 MB.

Each run is one process under `nice -n 5`. It prepares with the product ranker and answers `preparation cache` with a limit of 5. It reports the wall time and the process CPU time of the preparation and answer, and a digest of every field of every hit. Odd pairs ran one build first and even pairs the other first. In the edited case, one line is appended to `docs/architecture/system.md` in both clones before each pair, and the pair waits 2.5 s so that the edit is past the racy window.

The unchanged case ran from 05:06 to 05:08 UTC on 2026-12-19, and the one-minute load average was 19.9 when it ended. The edited case ran from 05:09 to 05:13, while a mutation run of nine test passes shared the machine, and the load average was 23.1 when it ended. Both builds of each pair ran under the same load.

## Results

The median is the mean of the two middle runs. The p95 is the nearest rank, which over 16 runs is the largest.

| Case and part                  | Before p50 | After p50 | Before p95 | After p95 | Pairs lower | Paired median difference |
| ------------------------------ | ---------: | --------: | ---------: | --------: | ----------: | -----------------------: |
| One document edited, CPU time  |   3,302 ms |  2,983 ms |   3,495 ms |  3,154 ms |    16 of 16 |                −319.5 ms |
| One document edited, wall time |   6,019 ms |  5,802 ms |   8,051 ms |  7,756 ms |     8 of 16 |                   +39 ms |
| Nothing changed, CPU time      |     948 ms |    957 ms |   1,021 ms |  1,031 ms |     7 of 16 |                    +5 ms |
| Nothing changed, wall time     |   1,916 ms |  1,653 ms |   2,943 ms |  4,073 ms |    10 of 16 |                 −71.5 ms |

All 64 runs gave the same answer digest, `3459f735f103f3a8`. No run failed.

After an edit, the query uses less CPU time than before ADR-0837 in every pair, so the cost ADR-0837 accepted is gone. Its wall time does not differ beyond the spread this load gives. On an unchanged repository the CPU time is 5 ms higher than with ADR-0837 at the paired median, lower in 7 of 16 pairs.

## Where the unchanged cost goes

An earlier round measured the same change while a reader still computed each record's key again. On an unchanged repository it used 43 ms more CPU time than ADR-0837 at the paired median, more in 14 of 16 pairs. Timing each step of a reused corpus in six processes per build found two causes:

- Computing each record's key again took 10 ms. ADR-0839 removed it.
- Each record carries its concept, which an ADR-0837 entry did not. Deserializing the records took 7.7 ms warm with concepts and 3.2 ms without. The concepts are 1.1 MB of the 19 MB.

ADR-0839 accepts the second until `pli_f741316a`. The step times and the earlier round are under `reuseSteps` and `earlierRounds` in [the evidence](knowledge-query-kept-concept-reads.json).

## Limits

The built packages were measured, not the installed CLI. One repository at one size was measured. The p95 over 16 runs is the largest run, so one slow run sets it. The edited case shared the machine with a mutation run. After an edit the query still reads every source-units shard, validates every source's units, and runs impact analysis over the whole scan; `pli_10466b54` takes these up.
