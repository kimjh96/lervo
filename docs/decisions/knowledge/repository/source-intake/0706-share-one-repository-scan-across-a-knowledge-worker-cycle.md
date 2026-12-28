# ADR-0706: Share one repository scan across a knowledge worker cycle

Status: `accepted`
Decision date: 2026-12-04
Amends: [ADR-0582](../../../distribution/0582-reuse-one-repository-scan-across-an-upgrade-command.md) (the knowledge worker cycle opens the same scope; a scope closes and empties when its run settles), [ADR-0494](../../maintenance/0494-recover-missing-document-evidence-before-requesting-owner-input.md) (an evidence recovery event's identity includes its time)
Amended by: [ADR-1058](../../maintenance/preparation/1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (a lint stores author histories for the next one)
Related: [ADR-0602](../../maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md), [ADR-0595](../../maintenance/0595-back-off-held-and-failing-residents-and-refresh-health-only-on-change.md)

## Context

On 2026-12-04 at about 04:24 KST the host knowledge worker on the owner's Mac (pid 9914, `lervo knowledge worker --watch --host`, 0.82.0) used 41 to 113% CPU and 610 MB to 1.0 GB RSS. It serves `lervo`, `argo`, and `axli`. By 04:36 its RSS was 1.4 GB. `sample` showed the main thread busy 80 to 95% of the time in fs promise callbacks, SQLite page reads, `JSON.stringify`, `RegExp.test`, sorting, synchronous Git processes, and GC.

The host log's cycle costs showed no fast loop. Each repository ran a full cycle on every wake, and each cycle repeated the same reads:

- `argo` stayed `queued` in `assessment`. Each cycle made one provider call (about 10 seconds), then yielded as [ADR-0485](../../semantics/0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md) requires, and its events woke the next cycle. Each cycle ran 6 repository scans.
- `lervo` woke on agent activity about every 30 to 60 seconds. 102 of its cycles in the log failed with `Knowledge convergence failed in /Users/jonghyeok/Lervo/lervo: event_id_conflict`. A wake resets the failure backoff of ADR-0595, so each failure was followed by the next full cycle.

We profiled copies of both repositories with an isolated home, a remote that points nowhere, Git hooks disabled, and a provider executable that fails at once. The live worker, repositories, and stores were only read.

- One `lervo knowledge worker --once` on the `argo` copy took 21 seconds and 23.6 seconds of CPU, with a 750 MB peak RSS, and did no work.
- A harness ran the installed 0.82.0 bundle's `runAutonomousKnowledgeWorker` in one process on the `lervo` copy. An idle cycle with nothing to do used 27 to 40 seconds of CPU; the first cycle used 87 seconds and peaked at 1.58 GB RSS. The heap after a forced GC stayed about 120 MB from cycle to cycle, so nothing in the heap grew.
- Process cost scopes in that harness showed 12 scans per `lervo` cycle: 8 under `convergence/discover/scan` (16 to 17 seconds of wall time) and 4 under `freshness/scan` (5 to 6.5 seconds). That is about 23 of the 30 CPU seconds of a cycle.
- Each scan read the same `store-view/tree`. Stack traces at each scan named the callers: discovery's complete scan; then, inside `inspectRepositoryKnowledgeCurrency`, `createKnowledgeInstructionBridgePlan`, `createRepositoryLayoutMigrationPlan` (twice), `evaluateCurrentRepositoryDocumentLayout` (three times), and lint with its normalization and rewriter inspections; then freshness's lint (four times). The JavaScript CPU profile matched: `scanRepositoryKnowledgeOnce`, its walk, `readRepositoryFileSource`, `canonicalJson`, `stableId`, and YAML parsing of source lineages.

ADR-0582 already reuses one scan while its fingerprint holds, but only inside `lervo upgrade`. The worker cycle had no scope.

The same harness reproduced the `event_id_conflict`. `appendFreshnessMaintenanceEvent` named an event by its type and receipt hash, while the event's content also carries `occurredAt`. A recovery record whose key left the cycle state, for example when its finding dropped out of the ordered set, can recur with the same receipt: the same work key, attempt 1, and the same outcome. On the copy, `evt_402da7061caa26a506f75d9c9ca18165` was stored on 2026-12-01 at 14:57:35, and each later cycle tried to store it again with a new time. The append threw before `writeFreshnessCycleState`, so the state never advanced, and every later cycle met the same conflict.

## Decision

### One worker cycle shares one scan

`runAutonomousKnowledgeWorker` runs each cycle inside `withRepositoryKnowledgeScanReuse`. Discovery, currency inspection, the layout and instruction-bridge plans, lint, and freshness inside one cycle reuse a scan of the same inputs while its ADR-0582 fingerprint holds. A write by a stage, a commit, or anyone else's edit changes the fingerprint, and the next inspection scans again. Exactness and every effect fence are unchanged; only the read is shared.

### A scope keeps nothing after its run

A timer or promise created inside the scope keeps its async context after the run settles. Before this decision, that held the scope's last scans for as long as the timer or promise lived. On the `lervo` copy, the heap after a forced GC grew from about 120 MB to about 290 MB once the cycle opened a scope. `withRepositoryKnowledgeScanReuse` therefore marks its scope closed and empties it when the run settles. A continuation that outlives the run scans without keeping anything, and the heap returned to about 120 MB. The scope is in `packages/repository-knowledge/src/scan-reuse.ts`.

### The same run reads one commit's author history once

Amended 2026-12-26. Tool ownership (ADR-0473) asks Git which authors touched every document, in one `git log` per 256 documents. On the owner's Mac, 53 `lervo` cycles of one day asked 625 times and started 4,705 `git log` processes for 83 minutes of wall time, while HEAD moved 35 times.

Inside the scope, a chunk's history is kept under its repository, commit, and exact paths. A commit names everything it can reach, so a kept answer needs no check, and a moved HEAD is another commit and is read. The 512-commit window still belongs to the whole chunk, so no answer changes. A history Git could not read is not kept. At most 64 chunks are kept, and they are released when the run settles. `lervo knowledge lint` also stores them for the next lint (amended 2026-12-28 by [ADR-1058](../../maintenance/preparation/1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md)). The histories are read and kept in `packages/repository-knowledge/src/document-author-history.ts`.

Twelve checks of 2,153 documents took 111.4, 57.1, and 82.4 seconds with 108 `git log` processes before, and 5.4, 10.9, and 19.1 seconds with 9 after, with equal results (three alternating pairs from source, load 50 to 55). The installed cycle is not measured yet.

### An evidence recovery event is named by its receipt and time

`appendFreshnessMaintenanceEvent` derives a `document.freshness.evidence.recovered` event's ID from the type, the receipt hash, and `occurredAt`. A recovery that recurs later is a new event and no longer an `event_id_conflict`. An exact retry with the same receipt and time stays idempotent.

`document.freshness.assessment.recorded` keeps its receipt-only ID. Its receipt already binds `assessedAt`, so it cannot recur the way a recovery does, and `readDocumentFreshnessAssessments` reads each assessment back by that ID and drops a record without its event. Both IDs come from `documentFreshnessAssessmentEventId` and `documentFreshnessRecoveryEventId` in `@lervo/repository-knowledge`, which the writer and the assessment store share, so the two cannot drift apart.

## States, privacy, and failure meaning

No event type, payload field, file, or column is added.

- The scope holds at most 2 scans and their fingerprints in the memory of one cycle, as ADR-0582 bounds them, and releases them when the cycle ends.
- Only new `document.freshness.evidence.recovered` events change ID derivation. Nothing reads a recovery event back by its ID. Stored events keep their IDs, and `document.freshness.assessment.recorded` IDs do not change, so the assessment store still finds every stored and new assessment.
- A recurring recovery adds one event each time it recurs. The recovery bound (attempt at most 16, and no retry after an exhausted cursor) still limits how often that happens.

## Consequences

Measured on the `lervo` copy with the installed 0.82.0 bundle, three cycles each, in cycles that only wait for an admitted provider. Cycles that failed with `event_id_conflict` are left out:

| Cycle             | Scans | Cycle CPU      | Discovery CPU  | Freshness CPU | Heap after GC |
| ----------------- | ----: | -------------- | -------------- | ------------- | ------------- |
| Before            |    12 | 28.5 to 31.3 s | 19.5 to 20.4 s | 7.8 to 9.6 s  | about 120 MB  |
| Scope, not closed |     2 | 12.7 to 18.7 s | 9.0 to 13.2 s  | 2.9 to 4.0 s  | about 290 MB  |
| Scope, closed     |     2 | 13.8 to 19.4 s | not measured   | not measured  | about 120 MB  |

In the repository's own worker fixture, the 7 cycles that bring it to currency scanned 137 times before and 30 times after; the cycle that verified currency scanned 32 times before and 2 after.

The rest of a cycle is not scanning. Discovery's `tool_ownership` runs 24 `git log` calls in 3 to 4 seconds, and the 6 remaining fingerprint checks cost about 2 seconds. Each cycle also reads the whole event log several times: CAS retention's roots, convergence replay in discovery and in the owner, historical obligations, and terminal skill usage. On the `argo` copy that was about 3.2 of 13.4 busy seconds. Follow-up: bound those reads by an event-store high-water mark, with a test that an event appended during the cycle is still read.

This decision does not change how often cycles run. `argo` still has 1,157 historical assessments and makes one provider call per cycle, so it keeps working, now with fewer scans per call. Whether the host is near idle while it yields over 30 minutes, and whether RSS stays flat over two hours, must be measured on the installed build after the release that carries this change. A cycle now keeps up to 2 scans until it ends, including across a provider call that can run for minutes, where each inspection used to release its own scan. The RSS measurement therefore reports the peak during a cycle as well as the level between cycles.

## Verification

Each test below fails on origin/main.

- `worker-cycle-scan-reuse.test.ts`: in the worker fixture, the cycle that verifies currency scans at most twice and checks the reused scan's fingerprint; on origin/main it scans 32 times. All cycles together scan at most 40 times; 137 on origin/main.
- `scan-reuse.test.ts`: a continuation started inside a scope that runs after the scope settles scans each time instead of reusing the settled scope's scan; on origin/main it reuses it.
- `document-author-history.test.ts`: three checks of the same documents in one run start one `git log`; a commit, another set of documents, another repository or a shallow clone at the same commit, a failed read, a set older than the 64 kept, and a caller that outlives the run are each read again.
- `freshness-maintenance-events.test.ts`: the same recovery receipt appended at two different times records two events; on origin/main the second append fails with `event_id_conflict`. An exact retry stays one event. An assessment event is found again by `documentFreshnessAssessmentEventId`, as the assessment store reads it; this case failed on the first revision of this change, which named assessments by their time too.
- `maintenance-recovery.test.ts` (`settles no-change only after an independent schema-5 assessment`) guards the assessment store's read-back end to end; it failed on that same first revision.
