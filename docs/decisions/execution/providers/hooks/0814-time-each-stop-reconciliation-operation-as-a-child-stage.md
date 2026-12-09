# ADR-0814: Time each Stop reconciliation operation as a child stage

Status: `accepted`
Decision date: 2026-12-09
Related: [ADR-0772](0772-time-each-stop-operation-under-its-own-stage.md), [ADR-0759](../../../distribution/0759-converge-the-event-writer-target-on-the-newest-schema-its-release-reads.md), [direct-terminal stages](../../../../specifications/execution/stage-observation-and-performance/direct-terminal-stages.md), [event envelope compatibility](../../../../specifications/execution/events-and-privacy/event-envelope-compatibility.md)

## Context

Stage catalog 3 (ADR-0772) times a terminal `Stop`'s reconciliation as one `stop_reconciliation` stage. On this Mac, 702 catalog 3 `Stop` hooks were recorded from 2026-12-08T15:32Z to 2026-12-09T07:07Z. `stop_reconciliation` had the highest mean of any stage, 912 ms. Its p50 was 516 ms, p90 1,648 ms, p99 7,225 ms, and its maximum 11,280 ms. 37 took more than 3 s, and 14 took more than the 6 s reconciliation deadline (`STOP_RECONCILIATION_MS`).

The stage covers seven operations: finding the claiming conversation, reading the turn's refusals, listing the newest generation's changes, recording the changed paths and held changes, widening the conversation's lease, settling pending claims and turn-check waits, and checking the branch commands that ran unchecked. The record could not show which one was slow (`pli_4d81b213`, `pli_3c352860`).

The deadline bounded only the Git calls and the wait before the scheduler lock. The lookup, the refusal reads, and claim settlement could start after it or run past it. The reconciliation then ran beyond the 6 s deadline, although it should have reported the turn as unchecked.

## Decision

1. **Stage catalog 4 names each reconciliation operation as a child of `stop_reconciliation`.** It adds seven stage IDs: `reconciliation_lookup`, `reconciliation_refusals`, `reconciliation_listing`, `reconciliation_record`, `reconciliation_lease`, `reconciliation_settlement`, and `reconciliation_branch_findings`. Each one's `parentStageId` must be `stop_reconciliation`. Catalogs 1 through 3 reject the new IDs.
2. **Catalog 4 needs event schema 27.** Schemas 1 through 26 reject an `execution.stages.observed` event with catalog 4. An observation uses the lowest catalog that names its stages, so a `Stop` without a reconciliation child still records catalog 3.
3. **A writer below 27 drops the child stages.** `stop_reconciliation` already contains their time, so the observation is catalog 3 exactly as ADR-0772 defined it. A writer below 25 then folds catalog 3 into catalog 2 as before.
4. **Naming a child stage changes no answer.** Each child stage only measures how long its operation took. It adds no hook deadline, no cancellation, and no failure reason. `stop_reconciliation` keeps its hook deadline and its failure meaning. A re-entered `Stop`, which observes no stages, runs the same operations untimed.
5. **Each operation is a step with its own deadline rule.** An operation that only reads (`reconciliation_lookup`, `reconciliation_refusals`, `reconciliation_listing`) starts only before the reconciliation deadline, and the reconciliation stops waiting for it at the deadline. An operation that writes (`reconciliation_record`, `reconciliation_lease`, and claim settlement) also starts only before the deadline, but then runs to the end, so no write stops halfway. The store's busy timeout and the guard before the scheduler lock bound how long it waits. Recording or clearing a turn-check wait is timed only, and runs after the deadline too, because it records that the turn ended unchecked. A step that cannot start or finish in time fails with `reconciliation_deadline_exceeded`.
6. **A reconciliation that ran out of time reports the turn as unchecked.** This includes a lookup that did not finish before the reconciliation found a conversation. The first `Stop` blocks once with the unverified reason. The final `Stop` records a turn-check wait for the resident, as a deferred reconciliation already does.
7. **A claim log that cannot settle never settles the turn.** When settlement fails, it is unknown which conflicts are new. The first `Stop` therefore names every conflict. If there is a conflict, the final `Stop` records the turn as unchecked for the resident and does not let it pass as settled.
8. **The branch check keeps its own deadline.** Its entries stay unchecked until a check finishes, and a later `Stop` checks them again, so it is timed as `reconciliation_branch_findings` but does not depend on the reconciliation's steps.
9. **The writer target becomes 27.** Under ADR-0759, the release that ships these readers raises the target. Activation still waits until every configured reader reads 27, and the backup goes to `schema-27/`.
10. **A stage's observation never outlives its parent's.** When the stage recorder closes a stage, it closes every stage still open beneath it at the same instant with the outcome `cancelled`. A later finish of such a stage changes nothing. This covers a write that a hook deadline left running inside `stop_reconciliation`, which decision 5 lets run to its end, and a stage that began after its own parent closed. The recorder owns this rule, so the hook budget and the observation finalizer add no case of their own. The parent keeps its own outcome, so a `stop_reconciliation` cut by the hook deadline still records `failed` with `hook_deadline_exceeded`. Without the rule, the open child made the stage tree invalid, the observation was dropped as `event_persistence_failed`, and the slowest `Stop` lost its record. `cancelled` describes only the observation; as decision 4 states, the operation itself is not cancelled.

## Consequences

- After activation, a slow `stop_reconciliation` names its slow operation. A day of `Stop` hooks on the installed build gives the slow step for `pli_3c352860`.
- A reconciliation no longer runs more than one step past its 6 s deadline. A write that started before the deadline can still finish after it, within its store and lock bounds.
- A turn whose lookup or settlement could not finish is reported as unchecked and is recorded for the resident, never reported as checked.
- A `Stop` that the hook deadline cut during reconciliation still records its observation. Its open operation appears as `cancelled`, timed up to the parent's end, and the time the write took after that is not recorded.
- Reports that sum the child stages must not add them to `stop_reconciliation`, because it already includes their time.
- The rollback floor becomes the first release that reads 27. Follow ADR-0759's rollback procedure with `schema-27/` in place of `schema-26/`.
