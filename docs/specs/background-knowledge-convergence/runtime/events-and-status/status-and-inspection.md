# States and status inspection

## States

| State                                  | Meaning                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `queued` / `running`                   | Durable work awaits admission or holds the exact current lease.                                               |
| `waiting_review` / `waiting_authority` | An exact review or authority dependency blocks progress; live path conflicts preserve user work.              |
| `retry_scheduled`                      | A bounded retry has an explicit schedule.                                                                     |
| `stale`                                | Source or context changed; old evidence cannot authorize completion.                                          |
| `recovery_required`                    | A journal or uncertain host effect must be reconciled before new writes.                                      |
| `attention_required`                   | A deterministic source, semantic, policy, usage, capacity, or budget condition requires a changed dependency. |
| `current` / `superseded`               | Exact scope completed or was explicitly replaced by a newer obligation.                                       |

## Source gate failures

The source gate adds no canonical event.

- `knowledge_materialization_busy`: an active managed reader or another writer prevented exclusive admission. This bounded `retry_scheduled` failure causes no source mutation.
- `knowledge_source_gate_invalid`: the private lock file or transaction could not be trusted; requires `attention_required`.

Public records contain only the normalized code. Native SQLite errors, physical paths, and source bytes remain private. A managed run reports its existing `repository_snapshot_failed` when source admission is busy or invalid.

## Status and inspection

Status separates `transport`, four-kind `debtCounts`, `outstanding`, `oldestAgeMilliseconds`, `activeStage`, `state`, `reason`, `lastVerifiedCurrency`, `baselineCurrent`, and `worker`.

A `retry_scheduled` status also carries `retry` with `attemptCount`, `attemptLimit`, and `nextAttemptAt`. Typed transient failures have a limit of 16 attempts. A stage failure without a typed convergence code, such as a numeric process exit status, is `knowledge_stage_failure_unclassified` with a limit of 4. Its last attempt records `attention_required` with private failure evidence and a reevaluation time six hours later ([ADR-0472](../../../../decisions/knowledge/documents/0472-start-absent-integration-refs-and-bound-untyped-stage-failures.md)). A stage whose effect a lint finding rolled back is `knowledge_lint_failed` instead. A stage is stopped only by an error finding on a path it wrote, or one that was not there before it; an older finding on a path it did not write never stops it. The stop is `attention_required`, its status carries `lintFailure` with each finding's code and repository-relative path, at most 20, and it waits until one of those files or the knowledge list under `.lervo/state/knowledge/current/structural/manifests` changes. It is then tried once; no clock retries it.

A `knowledge_normalization_outside_delegation` status also carries `scopeGap` with `pendingDocuments` and `outsideNormalizationRoots`, read from the stage's exact private dependency. These are repository-relative directory or root-file names, never document bodies ([ADR-0474](../../../../decisions/knowledge/documents/0474-name-normalization-documents-outside-the-delegation.md)).

A `knowledge_sources_parked` status also carries `parked` with `count` and `sources`, read from the stage's exact private dependency. Each source has `stage` (`canonical` or `normalization`), its repository-relative `path`, `reason` (`review_rejected` or `target_diverged`, plus `owner_decision` in state parked before [ADR-0561](../../../../decisions/foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)), and `attempts`. The status never shows reviewer text or document bytes. Every other stage of the obligation has finished. Editing a parked source readmits it; a `target_diverged` source is also readmitted when its integration-target bytes change ([ADR-0530](../../../../decisions/knowledge/maintenance/0530-keep-background-knowledge-moving-past-divergent-targets.md)) ([ADR-0479](../../../../decisions/knowledge/semantics/0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md)).

A `knowledge_verification_modified_sources` status also carries `verificationChanges` with `changedPathCount` and up to 256 repository-relative `paths`. A pinned verification suite changed these paths while it ran, as shown by the diff of its before and after snapshots. The snapshots hold only the bytes Git keeps, so ignored build output never counts ([ADR-0521](../../../../decisions/knowledge/semantics/0521-judge-convergence-verification-on-the-bytes-git-keeps.md)). The status never shows file contents ([ADR-0482](../../../../decisions/knowledge/semantics/0482-absorb-squash-merged-semantic-candidates-and-type-verification-source-changes.md)).

A `knowledge_verification_failed` status also carries `verificationFailure`: the `suiteId`, and the `commandId`, `status`, `exitCode` and `durationMs` of the first command that did not pass. It is read from the failed suite's private result, which the stage failure names as its dependency, so the resident's recorded observation and the health line name the command to fix ([ADR-0562](../../../../decisions/foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md) section 3). It never shows command output. A failed verification is not retried on a timer; it reruns once the sources, the delegation or Lervo's evaluation contract change, so the health line says so. A cause in the host environment, such as a missing tool on the service `PATH`, therefore needs a fix and a new source or Lervo change before the stage runs again. Before this, the Lervo repository was stopped from October to November 2026 with only `knowledge_verification_failed` and "recovery: none recorded"; the cause, `spawnSync pnpm ENOENT` and then a lint timeout, was found only by reading the result artifacts.

Each settled dependency records the evaluation contract that settled it, `adr-0485:<digest of the runtime's evaluation module>`. A stall settled under any other contract is requeued once by the new runtime and settles again under its contract. Uncertain-effect and recovery dependencies keep their own inspection. A `knowledge_sources_parked` status may list `stage: "lifecycle"` entries naming a parked plan kind ([ADR-0485](../../../../decisions/knowledge/semantics/0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md)).

A review whose bound context changed before any effect is regenerated, at most three times per obligation, instead of settling `review_context_stale`. Review context never binds the rebuildable publication root ([ADR-0486](../../../../decisions/knowledge/semantics/0486-regenerate-stale-semantic-candidates-and-reuse-repository-observation.md)). The owner asks the host to prepare each stage before its pre-stage currency check, so regeneration runs before that check could reject the stale review ([ADR-0490](../../../../decisions/knowledge/semantics/0490-regenerate-stale-semantic-candidates-before-the-pre-stage-check.md)).

Debt counts are `null` when an interrupted journal prevents a stable scan. This `recovery_required` status also carries `recoveryCommand: "lervo knowledge materialize --recover"`, the one owner command that resolves the journal. A journal whose owner process is still running is not interrupted: the resident cycle reports `busy`, and a stage records `knowledge_materialization_busy` as `retry_scheduled` ([ADR-0465](../../../../decisions/knowledge/documents/0465-commit-settled-knowledge-documents-at-batch-boundaries.md)). Historical verified currency remains visible but cannot establish present currency.

Worker health is independently `healthy`, `degraded`, or `not_running`, with state, heartbeat, and reason. A private bounded heartbeat projection updates every 15 seconds, expires after 120 seconds, verifies process liveness, and retains at most 64 residents. Queue emptiness, heartbeat, and zero lint errors alone never establish `baselineCurrent`.

CLI inspection failure exits with status 1 and only a bounded normalized error code. It emits no successful status or currency claim, private source path, native message, or stack. Untyped failure is `knowledge_inspection_failed`; typed source-kind and capture-capacity stops remain distinguishable. Storage closes after an opened inspection fails. This diagnostic boundary adds no event or writer authority.

## Capacity parking amendment

[ADR-0532](../../../../decisions/knowledge/maintenance/0532-continue-background-review-past-capacity-and-optional-context-failures.md) extends the parked-source reasons listed above with `layout_capacity_exceeded` at stage `canonical`. It is a parked-source reason, not a new public failure code or stage state. Owner-local status may show the parked path and reason; final lifecycle attention retains `knowledge_sources_parked`.

When the complete approved batch is blocked only by directory-file, directory-child, or repository capacity, it integrates no drafts. Candidate sources park, or all batch sources park when there is no candidate. Independently approved noncandidate coverage remains valid, and the cursor advances to later worksets or normalization. Unapplied drafts never count as integrated.

The private parking evidence binds `layoutCapacityHash` over observed counts, capacity policy, routes, and roles, alongside the source bindings and bounded blocker evidence. Changed source bytes or a changed layout hash readmit the source in a later obligation. An unrelated document-body edit does not release capacity. Existing unrelated overflow alone does not block a write under the amendment recorded in ADR-0532, but adding a document to a full directory remains blocked. Under [ADR-0583](../../../../decisions/knowledge/repository/layout/0583-hold-moves-that-overfill-a-directory-and-report-existing-overflow.md) this also covers a move or create into an over-limit directory at an equal count. Parking neither repairs the directory nor proves baseline currency.
