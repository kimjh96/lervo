# ADR-0721: Read a finding's evidence pages in one cycle

Status: `accepted`
Decision date: 2026-12-05
Amends: [ADR-0494](../../maintenance/0494-recover-missing-document-evidence-before-requesting-owner-input.md) (an incomplete evidence bundle pages forward within the same cycle, bounded by its attempts and a 20-second budget)
Related: [ADR-0716](0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md), [ADR-0715](../../repository/source-intake/0715-keep-the-repository-observation-across-resident-cycles.md), [issue #762](https://github.com/kimjh96/lervo/issues/762)

## Context

On 0.85.0, which carries ADR-0715, discovery in a `lervo` cycle fell to about 0.6 seconds of CPU, but a steady cycle still used 31 to 41 CPU seconds. The host log's cost scopes for the last six `lervo` cycles on 2026-12-04 put 17 to 19 seconds in `freshness` (or 19 to 28 in `freshness_prepare`), each with two scans, 242 `git ls-tree` and 361 `git cat-file` calls.

Every one of those cycles ended the same way: `findingCount 246`, `admittedCount 1`, `candidateCount 0`, `usageObserved 0`. The events show why. From 18:50 to 19:03 UTC each cycle appended one `document.freshness.evidence.recovered` for the same finding, with `attempt` advancing 7, 8 for one finding and then 1, 2, 3, 4, 5 for the next. ADR-0494 recovers an incomplete evidence bundle one bounded page at a time, and the stage reopens while a recovery still has a cursor. Each reopening observed all 246 findings again, scanning the repository and reading each finding's committed bytes, to read one more page. No provider was called. A finding that needed eight pages cost eight full observations.

In the same window the stage's own fence did not move. Sampling the store view every 20 seconds, its `HEAD`, its status, and the stored observation key stayed the same across three cycles; the open recovery reopened the stage each time.

## Decision

When a finding's evidence is deferred with a next cursor, the stage reads the next page in the same cycle instead of leaving it to the next one. It stops when:

- the recovery has no cursor, because the evidence is complete, unavailable, or exhausted after the 8 attempts ADR-0494 allows;
- 20 seconds have passed since the finding's first page in this cycle; the next cycle resumes from the recorded cursor;
- the run is cancelled, or the document changes under the generation (`DocumentFreshnessOperationError`), as before.

Every page still records its recovery state and appends its `document.freshness.evidence.recovered` event, with its own attempt number and receipt. A page that completes the evidence goes on to generation in the same cycle, as it did when that page arrived in a later cycle.

## States, privacy, and failure meaning

No event, field, file, or failure code is added. The recovery record and the event payloads are unchanged; several can now be written in one cycle. The 20-second bound keeps a cycle's paging within the cost of the observation it replaces.

## Consequences

A finding whose evidence needs several pages costs one observation of every finding instead of one per page. The pages themselves still cost what they did. This decision does not reduce the observation itself, nor the number of findings: ADR-0716 replaces the staleness report with the suspicion queue and stops suspecting records, which removes most of today's 246 findings once it is delivered. Whether the installed worker then rests while it waits must be measured after the release that carries both.

`terminal_skills`, at 10 to 11 CPU seconds per `lervo` cycle on 0.85.0, is the next largest cost. Its cause is not identified yet.

## Verification

Each test below fails on origin/main.

- `freshness-evidence-paging.test.ts`: a finding deferred three times with a cursor and then without one is generated four times in one `processFreshnessFindings` call, with the cursors in order, and ends with `attempts: 4` and no cursor; origin/main generates once. With the clock past the 20-second bound after the second page, the call stops at two pages and keeps the cursor for the next cycle; origin/main stops at one.
