# ADR-0840: Read the evidence window apart from a query's scan

Status: `accepted`
Decision date: 2026-12-19
Amended by: [ADR-1177](following/1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md) (a lint reads the window apart too, and only when it is asked)
Amends: [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md)
Amends: [ADR-0839](0839-keep-a-querys-concept-and-publication-reads-across-edits.md) (the witness schema is 3, not 2)
Amends: [ADR-0544](../../repository/source-intake/0544-observe-every-source-and-budget-only-retained-content.md) (a query's scan holds no execution evidence, so that evidence takes no share of its budget)
Amends: [ADR-0176](../../../execution/verification/0176-bounded-verification-result-sources.md) (a query checks verification results apart from its scan, and its snapshot ID leaves them out)
Amends: [ADR-0177](../../../execution/orchestration/0177-bounded-execution-event-sources.md) (a query's snapshot ID leaves execution events out)
Related: [ADR-0778](../../../execution/verification/execution-evidence/0778-resume-execution-evidence-verification-from-a-recorded-anchor.md)

## Context

ADR-0837 reuses a query's prepared corpus while everything it was read from holds, and keys the corpus by the build and the scan inputs. The scan inputs included the supplemental evidence sources: the newest 4,096 execution events and the verification corpus. The execution window moves whenever execution events are recorded, such as a turn or a stage being observed, so on a host where agents work the key changed between most queries. The CLI then prepared the whole corpus again: about 5.2 s of CPU time on this repository under load, where reusing the corpus took about 2.1 s.

The window does not change what a query finds. Ranking reads concepts, and the evidence sources are never concepts. Only impact analysis reads them: a claim or relation may cite an evidence unit, and impact judges whether the unit it cites still exists.

Collecting the window was also slower than it needed to be. Reading the window's member span asked SQLite for the smallest and the largest position in one query, which its planner answers by scanning the index; the profile of one query put 382 ms there.

## Decision

### The query reads the evidence window apart from its scan

`RepositoryKnowledgeQueryIndex.prepare` no longer gives the supplemental sources to the scan. It holds them in `SupplementalEvidenceUnits` in `packages/repository-knowledge/src/supplemental-evidence-units.ts`:

- **Checked when given.** Each source is checked against the supplemental source contract, for a duplicate path, and against the policy's file byte limit when the query starts, with the codes the scan used: `knowledge_evidence_source_invalid` and `knowledge_source_limit_exceeded`. A query fails on a broken window as it did before.
- **Units made once, when asked.** A source's unit is made by the same function the scan uses, `supplementalEvidenceUnit`, only the first time impact analysis asks, and once per query.
- **Asked only for what the scan does not hold.** Impact analysis looks up each cited unit and unit version in the scan first. Only those the scan does not hold are asked of the window. When there are none, the window is never asked and no evidence unit is made.

The scan inputs digest, and so the corpus key, no longer covers the window. Coverage, `skippedForBudget`, `retention`, and `sourceSnapshotId` describe the repository alone, and the window no longer shares the repository's file count and byte budgets. Normalization and migration still scan the window as a source, and their results do not change. Lint did too, until [ADR-1177](following/1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md). The structural plan leaves it out since [ADR-0934](0934-plan-structural-knowledge-from-the-repository-alone.md).

This covers every path that prepares through `RepositoryKnowledgeQueryIndex`: `lervo knowledge query`, managed search context, and the revisioned query that interactive repository context keeps.

### The witness records what the window was asked

The corpus witness schema is now 3, and the witness keeps `evidence`: the cited unit versions and units impact analysis asked the window for and those the window held, each as a sorted list, or `null` when it asked nothing. A later query reuses the corpus only when the window it is given holds, of what was asked, exactly what it held then. A witness of `null` is reused whatever the window holds. A preparation given no window, such as the find replay a resident CLI runs after a change, still records what it would have asked, with nothing held, because it shares the cache with queries that give one. A query given a window then reuses that corpus only while the window holds nothing of the ask, and a query given no window reuses a corpus only when the window held nothing that was asked. A witness stored under schema 2 is not reused.

### The window's member span is read from both ends of its index

The query that reads the oldest and newest positions of the window's members is now two subqueries, one per end, each answered from one end of the index. The profiled query spent 4 ms there instead of 382 ms, and collecting the window took 43 ms instead of 433 ms.

### Parts of an unchanged query that remain

This decision removes the preparation a moved window caused. It does not bring an unchanged query to the 1 second target: the built CLI used 1,829 to 2,085 ms of CPU time and 1,531 to 1,831 ms of wall time on this repository under load. Five CPU profiles of an unchanged query put the main thread's time here, as means:

| Part                                                                         |   Mean |
| ---------------------------------------------------------------------------- | -----: |
| Evaluating the CLI's modules at start, mostly the 15.4 MB repository runtime | 183 ms |
| Building the lexical index from the prepared corpus                          | 152 ms |
| Reading and deserializing the prepared corpus and witness                    | 135 ms |
| Loading the 8.4 MB generated validators to validate the verification suite   | 104 ms |
| Garbage collection                                                           | 105 ms |
| Ranking the query                                                            |  74 ms |
| Quality evidence, the quality snapshot, and owner rule sources               |  73 ms |
| Checking the scan fingerprint on the main thread                             |  66 ms |
| Collecting the evidence window and other interactive sources                 |  66 ms |
| Idle, waiting on Git, files, and SQLite                                      | 394 ms |

`git status`, which the fingerprint check runs to find ignored paths, took 180 to 230 ms alone in the same clone. The concepts ADR-0839 added to each record are 4.5 ms of the deserializing.

None of these parts is accepted here. `pli_f741316a` stays open and takes them up, measured against this table, until an installed query on an unchanged repository is at most 1 second at p95 or each part that remains is kept with a measured reason.

## Verification

- `packages/repository-knowledge/test/supplemental-evidence-units.test.ts` checks that the window holds exactly the evidence units a scan of the same sources makes, that its units are made only when asked and once, that its ask is recorded and compared with a later window, that an ask made without a window is recorded as holding nothing, and that a broken source or one over the byte limit fails with its code.
- `packages/repository-knowledge/test/impact-cited-units.test.ts` checks that impact analysis asks the window only for citations the scan does not hold, and asks nothing when the scan holds every citation or nothing is cited.
- `packages/repository-knowledge/test/prepared-corpus.test.ts` checks that a corpus is kept across windows no claim cites but not across builds, prepared again once the window no longer holds what a claim cites, and that a corpus prepared without a window and one prepared with it are each prepared again for a query whose window holds the cited unit differently, with the answers of a query that keeps no corpus.
- Eleven mutations each fail at least one of these tests: reusing whatever the window holds, recording nothing for a preparation without a window, reusing any corpus for a query without a window, not merging what the window holds into impact, a witness without its evidence, asking for citations the scan holds, no byte limit, a duplicate path, making the units in the constructor or on a later microtask, and the window back in the scan inputs.
- Built CLIs of `3bc889f20` and of this change ran in alternating pairs on one clone of this repository, as [the measurements](../../../../evidence/quality/knowledge-query-evidence-apart.md) record. When the window moved by one event per pair, before prepared the corpus again in 16 of 16 runs and this change in none, and CPU time fell from 5,207 ms to 2,052 ms at p50, lower in 16 of 16 pairs. With nothing changed, two rounds of 16 pairs differed by −70.3 ms and +2.5 ms of CPU time at the paired median. All 96 runs gave the same answer.

## Limits

The built CLI was measured, not the installed CLI; installed runs are recorded after release. One repository at one size was measured, under a load average of 17 to 32. Both builds ran on one clone, because a fresh APFS copy of the same build used 396 to 498 ms more CPU time at the paired median, for a cause not found. Each moved window gained one `context.selected` event. A query that a moved window does force to prepare again, because the window stopped holding what a claim cites, prepares the whole corpus as before; that case was not measured.
