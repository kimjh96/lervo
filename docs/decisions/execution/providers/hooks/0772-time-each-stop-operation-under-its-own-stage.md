# ADR-0772: Time each Stop operation under its own stage

Status: `accepted`
Decision date: 2026-12-08
Related: [ADR-0531](0531-bound-terminal-hooks-and-retain-degraded-context.md), [ADR-0759](../../../distribution/0759-converge-the-event-writer-target-on-the-newest-schema-its-release-reads.md), [direct-terminal stages](../../../../specifications/execution/stage-observation-and-performance/direct-terminal-stages.md), [event envelope compatibility](../../../../specifications/execution/events-and-privacy/event-envelope-compatibility.md)

## Context

A terminal `Stop` records its timing in `execution.stages.observed` with stage catalog 2. The stage recorder adds up every measurement that uses the same stage ID. `Stop` measured four separate operations as `lifecycle_inspection`, along with the lifecycle inspection itself:

- `reconcileStop`, which settles the turn's claims;
- the prepared turn expectation;
- turn governance;
- context outcomes.

Two more operations ran without any stage: the session checkpoint and the block decision.

On this Mac, 925 `Stop` hooks were recorded from 2026-12-07 to 2026-12-08. Of these, 105 took more than 3 s. In the 38 failed hooks, the time outside every stage averaged 2,766 ms and reached 9,229 ms. One failed `Stop` took 14,337 ms in total: `lifecycle_inspection` took 4,819 ms, and 8,971 ms fell outside every stage. The record could not show which operation was slow (`pli_3c352860`).

## Decision

1. **Stage catalog 3 names each `Stop` operation.** It adds six stage IDs: `session_checkpoint`, `stop_reconciliation`, `turn_expectation`, `stop_decision`, `turn_governance`, and `context_outcomes`. `lifecycle_inspection` keeps only `inspectTerminalLifecycle`, and the workspace attach of `UserPromptSubmit`. Catalogs 1 and 2 reject the new IDs.
2. **Catalog 3 needs event schema 25.** Schemas 1 through 24 reject an `execution.stages.observed` event with catalog 3. The payload schema keeps one definition for all versions.
3. **An observation uses the lowest catalog that names its stages.** A hook that measured no catalog 3 stage still records catalog 2. Managed work keeps catalog 2.
4. **A writer below 25 records catalog 2 as catalog 2 meant it.** Before validation, the four lifecycle operations become one `lifecycle_inspection` stage. Its duration is their sum, and its outcome is the worst of theirs. The checkpoint and the block decision are dropped, because catalog 2 never measured them. Once the writer selects 25, the event is written at schema 25.
5. **Naming a stage changes no answer.** The four operations that catalog 2 measured as `lifecycle_inspection` keep its shared hook deadline, and a failure in one of them still reports `lifecycle_inspection_failed`. The session checkpoint and the block decision ran outside every stage, so their stages only time them: no hook deadline, no cancellation, and no failure reason. The checkpoint keeps its own 2 s deadline, and the block decision's checks keep theirs. A block reason therefore never becomes a failed hook because the hook ran late.
6. **The writer target becomes 25.** Under ADR-0759, the release that ships these readers raises the target. Activation still waits until every configured reader reads 25, and the backup goes to `schema-25/`.

## Consequences

- After activation, a slow `Stop` names its slow operation, and a failed one names the stage that failed. The remaining time outside every stage covers only hook dispatch, input parsing, and the answer.
- Reports that compare `lifecycle_inspection` across catalogs must split by `stageCatalogVersion`. A catalog 3 `lifecycle_inspection` measures less than a catalog 2 one.
- The rollback floor becomes the first release that reads 25. Follow ADR-0759's rollback procedure with `schema-25/` in place of `schema-24/`.
