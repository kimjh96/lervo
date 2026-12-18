# Knowledge maintenance recovery and speed

Status: `in_progress`
As of: 2026-10-09
Scope: first delivery installed on Mac and WSL; complete protocol and seven-day acceptance pending

## Outcome and decisions

Make automatic maintenance advance despite unrelated queued work, recover missing evidence without a user bookkeeping command, and return useful status promptly. Currency remains an evidence claim; health, queue drainage, and zero lint errors cannot substitute for it.

The [investigation](../../evidence/quality/knowledge-maintenance-recovery-and-speed-design.md) reproduced directory evidence loss and measured one 22.147-second local convergence status read. Proposed decisions are [ADR-0493 scheduling and safe effects](../../decisions/knowledge/maintenance/0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md), [ADR-0494 evidence recovery](../../decisions/knowledge/maintenance/0494-recover-missing-document-evidence-before-requesting-owner-input.md), and [ADR-0495 observations and processing cost](../../decisions/knowledge/maintenance/0495-separate-fast-maintenance-status-from-expensive-verification.md). The first implementation follows their bounded preparation, evidence, and observation boundaries; the complete scheduling and incremental-inspection proposals remain open.

This work extends [autonomous background convergence](autonomous-background-convergence.md) and [document freshness](../../specifications/knowledge/document-freshness.md). It does not widen principal authority. Installed reader deployment is recorded in the implementation evidence; complete protocol and canary acceptance remain open.

## Responsibility and dependency boundaries

| Boundary                                               | Responsibility and intended changes                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@lervo/repository-knowledge`                          | Typed evidence/assessment contracts, dependency-bound admission and supersession, no-change witness evaluation, deterministic queue policy. Pure decisions have no Git, filesystem, Hub, or provider imports; dedicated receipt and working-state adapters retain the existing package I/O boundary. |
| `@lervo/repository-knowledge-runtime` evidence adapter | Git object resolution, directory-child selection and bounded paging, evidence preflight and recoverable receipts. Split collection from policy evaluation rather than expanding the current helper indefinitely.                                                                                     |
| Runtime maintenance scheduler                          | Queue eligibility, fairness, wake times, and one-call quantum. Worker remains composition; separate preparation, durable continuation, and consequential-effect admission.                                                                                                                           |
| Runtime apply/integration                              | Existing owner fence, source journal, scoped leases, independent review, commit selection, and post-commit rebind. Read-set validation precedes every effect.                                                                                                                                        |
| Runtime observation and batch planner                  | Bounded observation store, exact component invalidation, event-tail cursors, single preflight, persistent cost controller. Metadata status and authoritative inspection remain separate entrypoints.                                                                                                 |
| Storage, event, and CLI contracts                      | Versioned readers, event registry, projection limits, explicit unknown coverage, compatibility fixtures, and phase timings. CLI composes services without owning policy.                                                                                                                             |

Before source edits, resolve canonical instructions and inspect each target's responsibility and dependency boundary. Apply the code-convention module-split signals and review checklist to every changed source. Retain common Codex/Claude contracts and local operation without a Hub.

## First source delivery

Implemented bounded file/tree evidence and preflight, exact legacy-empty-candidate recovery, independently reviewed no-change receipts, dependency and dirty-source invalidation, reader-first event schema 5, metadata-only status, resident provider quanta, single normalization preflight, byte packing, exact review continuation, and retained timeout learning. See the [implementation evidence](../../evidence/quality/knowledge-maintenance-recovery-and-speed-implementation.md) for checks and limits.

The resident reserves a preparation turn after two convergence turns. This counter is a bounded initial scheduler, not proof of the proposed eligible-provider-turn latency gate. Existing repository and host cycle locks remain around each bounded turn; apply retains the parked-convergence gate. Complete directory-page assessments, uncertain freshness-call reconciliation, exclusive apply/rebind crash proof, anchored incremental inspection, phase-wide metrics, and the installed seven-day canary remain bounded next scopes.

## Delivery order

### 1. Reader compatibility and attributable observations

Register proposed event fields and closed failure codes, add readers and schema fixtures, and define legacy candidate/projection migration. Record capture, history, evidence, generation, review, apply, verification, and wait durations independently. Capture paired task-base benchmark inputs before changing performance behavior.

Implement metadata status with missing/corrupt observation coverage explicitly unknown. This read-only improvement can ship before scheduler effects. Readers precede producers; old CLI consumers must retain documented semantics during the compatibility window. Require an explicit versioned activation plan and rollback fixtures before writing new events.

### 2. Evidence recovery and detector settlement

Fix file/tree resolution and bounded directory evidence. Add deterministic preflight before provider generation and technical recovery distinct from owner authority. Reclassify only legacy candidates with an evidenced technical failure; preserve owner rejection and exact held patches.

Bind supersession and no-change assessment to document, dependency, reference, policy, and verification hashes. The detector consumes only valid current witnesses. Run the two installed empty candidates through recovery after local fixtures and common adapters pass. No global reclassification or warning suppression is permitted.

### 3. Fair preparation and safe effects

Introduce independent ready queues and bounded scheduling quanta. Separate snapshot capture from provider work, preserve current admission/spend ceilings, and persist exact resumable receipts. Reserve eligible freshness preparation after at most two other provider turns; measure excluded time explicitly.

Keep the old effect gate until the exclusive apply boundary, interrupted-journal recovery, exact read-set revalidation, and unfinished-batch checkpoint/rebind protocol pass crash and concurrent-write tests. Start with freshness observation/evidence preparation during queued normalization; enable overlapping candidate generation and effects only as their prerequisites pass.

### 4. Incremental inspection and review-aware batching

The knowledge-query preparation slice in [ADR-0497](../../decisions/operations/storage/0497-reuse-exact-event-page-verification.md) shares execution/verification traversal and reuses validation only after all raw event bytes are reread. Its [evidence](../../evidence/quality/knowledge-query-preparation-performance.md) is separate from the anchored incremental-observation and full-inspection gates below. It must preserve exact query results and source counts; reducing search or history coverage is not an optimization acceptance path.

The next preparation slice in [ADR-0498](../../decisions/knowledge/maintenance/0498-prepare-fresh-knowledge-reads-in-order.md) compiles exclusion patterns per scan and overlaps fresh sidecar/publication reads while retaining registry order. Acceptance requires complete scan and query equivalence over 30 alternating pairs, safe-file regressions, policy refresh, and unchanged coverage. It does not authorize persistent observation reuse or establish installed latency.

[ADR-0499](../../decisions/knowledge/maintenance/0499-reuse-content-bound-knowledge-preparation-projections.md) adds per-source extraction, per-sidecar decoding, and adapter field-analysis reuse across processes after fresh byte observation. Acceptance requires exact full/cached output equality, changed-file recomputation, cache deletion/corruption/concurrent-write recovery, and 30 alternating performance pairs with fresh-process and cold-cache costs reported. Whole-index ranking statistics remain current; lifecycle/write scans retain their full reference path.

[ADR-0500](../../decisions/knowledge/maintenance/0500-avoid-duplicate-knowledge-cache-representations.md) removes intermediate whole-cache JSON strings and duplicated lexical frequency representations. Acceptance requires lower fresh-process peak RSS over 30 alternating pairs against ADR-0499, unchanged complete outputs and inventory, cold-create measurements, and legacy/binary failure recovery without forced GC, heap flags, or lower coverage.

[ADR-0829](../../decisions/knowledge/maintenance/preparation/0829-reuse-an-unchanged-files-reading-across-query-processes.md) persists each admitted file's reading with its stat stamp, so a query reads only files whose stamp moved. Acceptance requires a test showing no reread of an unchanged file in a new process, a reread of a same-size edit with a restored modification time, full/cached scan equality, and installed p95 of 10 runs before and after, idle and loaded, against the 1 s CLI target.

[ADR-0831](../../decisions/knowledge/maintenance/preparation/0831-store-query-preparation-caches-as-keyed-shards.md) stores those projections as keyed shards and drops file text from `file-reads`, so cache input and output follow the change rather than the repository. Acceptance requires tests showing that an unchanged key set replaces no shard and a corrupt shard loses only its own entries, and paired before-and-after runs on this repository under load.

[ADR-0833](../../decisions/knowledge/maintenance/preparation/0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md) profiles each part ADR-0831 left proportional to the repository. The Lexical v2 index assembles postings for the terms searches ask for, up to the cost of building them all, and every concept sidecar that decodes to plain data is reused. Acceptance requires equal results before and after, tests for both, and paired runs on this repository under load. The parts it keeps, with their reasons, are two follow-ups: reusing the prepared corpus, and the walk.

[ADR-0835](../../decisions/knowledge/maintenance/preparation/0835-walk-a-querys-repository-concurrently-in-recorded-order.md) answers the walk follow-up. A change feed took longer to drain than the walk, so the walk lists, probes, and stats concurrently and records its steps in sorted depth-first order. Acceptance requires identical sources, fingerprint, and failures to a sequential walk, tests for order, failures, and the file limit, and paired runs on this repository under load.

[ADR-0837](../../decisions/knowledge/maintenance/preparation/0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md) answers the corpus follow-up for an unchanged repository. A query reuses the prepared corpus while everything it was read from holds, and after an edit prepares the whole corpus again until `pli_6dcbd9c3`. Acceptance requires answers equal to a preparation without caches, tests that each input change prepares again, paired runs on this repository under load for an unchanged and an edited repository, and the ADR-0833 replay measured again.

[ADR-0838](../../decisions/knowledge/maintenance/preparation/0838-keep-a-stopped-querys-file-readings-and-extractions.md) keeps a stopped query's work. A query rejected by its deadline or a failure keeps the file readings and source units its scan finished, without pruning, so the next query does not start cold again. Acceptance requires tests that the next query rereads and re-extracts only what the stopped one did not reach, and installed runs of back-to-back cold queries under load.

Share one prepared observation within a snapshot and persist bounded reconstructible components across processes. Validate event anchors and dependency invalidation. Use explicit deadlines and partial coverage for authoritative inspection. Cached/full outputs must be equivalent before reuse reaches write preparation.

Build normalization preflight once. Select by byte, unit, call, review-output, and elapsed capacity with fair handling of oversized documents. Preserve measured cost limits across obligations and reuse only exact independently verified artifacts. A review timeout subdivides unchanged envelopes while uncertain calls reconcile before retry.

### 5. Installed verification and release

Record reviewed release intent for CLI or bundled-private changes. Run source quality, relevant contract/lifecycle tests, release completion against the implementation task base, and migration followed by lint. Install compatible reader builds before activating writers on Mac and WSL. Preserve owner fencing and the existing public/private release workflow.

Run a seven-day installed canary with ongoing developer commits, foreground activity, ownership turnover, and no-Hub fallback. Store exact versions, source/contract hashes, spend/usage evidence, exclusions, and latency distributions. Do not check completion from documentation, heartbeat, a single fast command, or a terminal Stop.

## Acceptance gates

Source verification for the first delivery is recorded in the [implementation evidence](../../evidence/quality/knowledge-maintenance-recovery-and-speed-implementation.md). Grouped gates remain unchecked where installed, crash, performance, or full protocol evidence is still missing.

- [x] Interactive knowledge preparation removes duplicate traversal and reuses only freshly byte-verified event pages. Thirty local alternating pairs preserve all 4,154 supplemental sources and exact query results, with lower median/p95 preparation time. [ADR-0497 evidence](../../evidence/quality/knowledge-query-preparation-performance.md) does not establish the broader incremental-inspection or installed gates.
- [x] Fresh repository preparation compiles policy once per scan and overlaps independent reads without reducing inventory. Thirty local alternating pairs preserve all 10,309 sources, 80,158 units, and complete query results; preparation median/p95 improve. [ADR-0498 evidence](../../evidence/quality/knowledge-repository-preparation-performance.md) records timing exclusions and unchanged coverage; installed and persistent-reuse gates remain open.
- [x] Query preparation reuses extraction and adapter analysis across fresh processes after reading current bytes. Thirty alternating pairs preserve complete responses; a full/cached scan preserves 10,320 sources and 81,505 units. [ADR-0499 evidence](../../evidence/quality/knowledge-incremental-preparation-performance.md) records the 38.44 percent median preparation reduction, cold and memory costs, exact mutation/failure recovery, and unchanged coverage. Installed, write-preparation reuse, Hit quality, and full-inspection gates remain open.
- [x] Preparation removes duplicate cache representations without source/result limits or GC flags. Thirty fresh-process pairs preserve full-reference responses and reduce warm peak RSS median 15.95 percent; five cold pairs reduce median peak RSS 23.10 percent. [ADR-0500 evidence](../../evidence/quality/knowledge-preparation-memory-performance.md) records unchanged complete coverage, legacy/binary recovery, stable preparation median, and the observed p95 latency increase. Installed and Hit-quality gates remain open.
- [x] Compatible event/state readers pass old/new and rollback fixtures before writer activation. Source transition fixtures passed, and actual Mac/WSL Node and Hub readers through schema 5 were observed before the scoped Lervo activation.
- [ ] Small and oversized directory changes, renames, deletion, shallow history, unusual path bytes, and sensitive exclusions produce exact bounded evidence or a named recoverable failure. Empty coverage makes zero generation calls.
- [ ] The two installed evidence-empty candidates recover without owner bookkeeping. Genuine ambiguity and verified owner-held patches retain their authority.
- [ ] Valid no-change witnesses settle only the matching stale finding; dependency edits restore it. Normalization mismatch and broken links remain visible until independently resolved.
- [ ] Continual normalization enqueueing cannot starve eligible freshness preparation. One blocked item cannot monopolize other queues, and known budget resets wake without a repository edit.
- [ ] Open conversations cannot starve background knowledge ([ADR-0675](../../decisions/knowledge/maintenance/0675-give-background-knowledge-a-bounded-share-while-turns-run.md)). An installed owner host records background provider calls on a working day with ADE conversations open, one at a time while turns run ([ADR-0810](../../decisions/knowledge/maintenance/admission/0810-run-background-knowledge-one-call-at-a-time-while-turns-run.md)). Its `UserPromptSubmit` and `Stop` stage totals with a share call in flight stay within the ADR's measured bound of those without one. Source tests and a controlled run on the Mac have landed; the installed day has not.
- [ ] Owner loss, source conflicts, dirty developer targets, and crashes around journal/apply/event/commit/rebind produce at most one effect and no stale review reuse.
- [ ] A query reads only files whose stat stamp moved since the last query ([ADR-0829](../../decisions/knowledge/maintenance/preparation/0829-reuse-an-unchanged-files-reading-across-query-processes.md)). Source tests show no reread of an unchanged file in a new process; installed p95 of 10 `lervo knowledge query` runs, before and after, idle and loaded, is not yet recorded.
- [ ] A query stores again only the preparation cache shards whose entries changed, and keeps no file text in them ([ADR-0831](../../decisions/knowledge/maintenance/preparation/0831-store-query-preparation-caches-as-keyed-shards.md)). Source tests and paired runs on built packages are recorded; installed runs are not yet recorded.
- [ ] A query builds lexical postings only for the terms its searches ask for, keeps them for later searches on the same index, and reuses every plain-data concept sidecar ([ADR-0833](../../decisions/knowledge/maintenance/preparation/0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md)). Source tests, equal results, and paired runs on built packages for one query and for the 40-query find replay are recorded; installed runs are not yet recorded.
- [ ] A query walks each directory's entries concurrently and records sources, fingerprint, and failures in sorted depth-first order ([ADR-0835](../../decisions/knowledge/maintenance/preparation/0835-walk-a-querys-repository-concurrently-in-recorded-order.md)). Source tests, identical results, and paired runs on built packages are recorded; installed runs are not yet recorded.
- [ ] A query on an unchanged repository reuses the prepared corpus while everything it was read from holds ([ADR-0837](../../decisions/knowledge/maintenance/preparation/0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md)). Source tests, equal answers, and paired runs on built packages for an unchanged and an edited repository and for the 40-query find replay are recorded; installed runs are not yet recorded.
- [ ] A query stopped by its deadline or a failure keeps the file readings and source units its scan finished ([ADR-0838](../../decisions/knowledge/maintenance/preparation/0838-keep-a-stopped-querys-file-readings-and-extractions.md)). Source tests and mutations are recorded; installed runs of back-to-back cold queries under load are not yet recorded.
- [ ] Status makes no provider call, Hub round trip, full scan, or history replay. Warm p95 is at most 1 second and cold p95 at most 2 seconds, including unknown output, in the declared paired benchmark.
- [ ] Event-only progress performs zero full recaptures. Cached/full digests match for same-size edits, restored timestamps, untracked/deleted files, index changes, event replacement, and policy/role/materialization changes.
- [ ] Full inspection p95 is at most 30 seconds and Lervo CPU is at least 50 percent lower than the paired task-base build. Timeouts expose partial coverage.
- [ ] Review-aware batches retain cost learning across source churn, do not starve small documents, and resume exact verified subsets after timeout without weakening coverage.
- [ ] Median and p95 independently reviewed settlement time improve at least 50 percent for the same finite backlog, descriptor, and spend ceiling; unstable provider comparisons cannot earn this gate.
- [ ] Over seven installed days, eligible safety/entrypoint findings start evidence preparation within 10 minutes at p95 and at least 90 percent of eligible in-scope non-owner-held work settles within 24 hours. Report wall and excluded time, foreground impact, and host resource limits.
- [ ] Relevant common provider, lifecycle, quality, migration/lint, and release-completion checks pass with exact installed version evidence. Native provider journeys are recorded individually.

## Risks and fallback

The main safety risk is changing canonical bytes while another batch holds an approval over them. Keep the existing effect gate until the replacement protocol is proven. The main reporting risk is presenting an old cached observation as current. Return explicit age/coverage and require authoritative revalidation for effects. The main cost risk is unbounded evidence paging or retries; enforce per-work limits, exact attempt keys, budget accounting, and bounded projections.

Rollout can stop new preparation and return to existing scheduling while retaining canonical events and receipts. Rollback must never discard started journals or treat a new unknown schema as successful settlement. No fallback may suppress findings, increase authority, or reset uncertain effects.
