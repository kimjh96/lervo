# Direct-terminal stages

Direct hooks measure only Lervo-owned ingress, repository discovery, lifecycle inspection, corpus preparation, query projection, repository snapshot, search, exact loading, context assembly, event commit, and total. Catalog version 2 names the current provider projection stage `query_projection`; `projection_admission` exists only to keep catalog version 1 evidence readable.

Catalog version 3 ([ADR-0772](../../../decisions/execution/providers/hooks/0772-time-each-stop-operation-under-its-own-stage.md)) times each operation of a `Stop` under its own stage: `session_checkpoint`, `stop_reconciliation`, `turn_expectation`, `stop_decision`, `turn_governance`, and `context_outcomes`. `lifecycle_inspection` then covers only the lifecycle inspection, and the workspace attach of `UserPromptSubmit`. An observation uses the lowest catalog that names its stages. Catalog 3 needs event schema 25. A writer below 25 records catalog 2: the reconciliation, expectation, governance, and outcomes stages become one `lifecycle_inspection` with their summed duration and worst outcome, and the checkpoint and decision stages are dropped. The reconciliation, expectation, governance, and outcomes stages keep the hook deadline, and a failure in one of them reports `lifecycle_inspection_failed`. The checkpoint and decision stages only time their operations: they add no deadline, cancellation, or failure reason, so a block reason is never turned into a failed hook.

Current direct projection includes capability-free runner startup and one query-producing provider turn, with no separate synthetic readiness turn. Direct hooks do not observe the provider turn outside the hook.

## Scan and cache reuse

Terminal lifecycle inspection may reuse one exact prepared repository-knowledge scan across its read-only compiler checks. Its knowledge-only result may be retained as a rebuildable local cache bound to CLI version, repository snapshot revision, and supplemental-source digest. An active materialization transaction, any coordinate mismatch, invalid state, or technical inspection failure prevents reuse. Reuse changes neither lifecycle findings nor evidence meaning.

The current direct-terminal environment profile leaves cache state `unknown`; timing reports do not infer warm or cold cohorts from cache behavior.

A changed root declaration verifies its knowledge disposition and prepares that exact cache before its event is accepted. Stop evaluates cheap required coordinates first and skips the full knowledge scan when an unchanged or already non-current turn cannot benefit. Prompt preparation reuses one configured scan across instruction and search consumers.

The prepared repository-snapshot cache retains at most 64 observations. Retention orders older entries by observed file modification time and preserves the just-written observation during that write; random observation IDs do not encode age. A missing initial snapshot cannot be reconstructed from the current worktree after edits or treated as an unchanged turn. Snapshot retention failure leaves before/after canonicalization evidence unavailable rather than inventing a baseline.

## Projection and evidence

Provider query projection loads only its workstream and publication-language prerequisites while corpus preparation and repository snapshotting run concurrently. The joined result is rejected if independently observed project or publication-language coordinates disagree. Each materially changed measured implementation has a distinct hook build digest in its environment profile; reports retain older cohorts rather than merge them.

A version 1 writer skips version 2 stage evidence and preserves the documented availability-safe hook result. A version 2 writer stores the profile in local CAS and appends a system-authored event. Measurement or persistence failure records no false success and leaves coverage partial or unavailable; it does not erase or reinterpret a valid context or turn event. Projections reject duplicate hook sets and cross-session joins and never add durations across environment profiles.
