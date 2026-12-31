# Local diagnostics

Status: `active`
As of: 2026-12-31

`lervo doctor` and `lervo trace` read one repository's local sources and report what they find. Neither repairs, writes, or sends anything. `@lervo/diagnostics` owns the report contracts, and the CLI modules `apps/cli/src/doctor-command.ts` and `trace-command.ts` render them.

Reading makes no store. A folder in which Lervo never recorded anything has no event store, and none is made there by `lervo doctor`, `lervo trace`, `lervo state status`, a `lervo state prune` without `--apply`, a knowledge query or lint, or the look at the terminal lifecycle outside a turn. `apps/cli/src/recorded-storage.ts` opens the records for a command that has nothing to say without them, and that command fails with `project_records_missing`. A query in such a folder records no `knowledge.query.answered`.

That a store is not there does not show that there never was one, so the words say only what was seen. `packages/project-storage/src/store-presence.ts` looks without changing anything, and the event check of `lervo doctor` carries what it found in `source`. A store that holds no event has no `source`.

| `source`        | What was seen                                                                                                               | Event check        |
| --------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `missing`       | No event store in this folder.                                                                                              | `healthy`, count 0 |
| `content_left`  | No event store, but files are left in the content store beside it. The store may have been lost.                            | `unknown`, count 0 |
| `in_repository` | No event store in this linked worktree, but its repository has one. The message names the repository to run the command in. | `unknown`, count 0 |

`content_left` comes first when both hold. An `unknown` event check brings no issue code: nothing is known to be broken, and the message is the next step.

## `lervo doctor`

`lervo doctor [--root <path>] [--scope <all|knowledge|documents|skills|providers|search>] [--json]` runs the checks of one scope: the event chain, the document registry and its source files, skill packages and their lock, the Codex and Claude executables, and the search engine selection.

- A check is `healthy`, `unhealthy`, or `unknown`. A check that could not run is `unknown`, never healthy.
- A limited scope says that it is not the overall project status.
- Recovery guidance names the next check. It performs no fix.
- `--deliberation <deliberation-id>` inspects one deliberation instead and cannot be combined with `--scope`.

## `lervo trace`

`lervo trace [last|run-id]` returns one page of a run's events, 50 by default and at most 100 with `--page-size`. `--event-type` filters the page.

- `--cursor <cursor>` continues a page. The cursor is bound to the event snapshot of the first request, so changed source events end it with `trace_cursor_stale`.
- `--full` returns the complete report of at most 1,000 events. A larger run fails with `trace_result_too_large` instead of returning a part as the whole.
- `--capabilities` returns the modes and limits for automation to read.
- `--deliberation <deliberation-id>` and `--work <work-id>` trace a deliberation or a piece of work.

[The 0.1.0 migration](../../migrations/0.1.0-trace-bounded-default.md) records why the default is a page.

## Decisions

- [ADR-0030: Converged knowledge candidates and local diagnostics](../../decisions/knowledge/repository/canonicalization/0030-evidence-bound-knowledge-candidates.md), whose part on trace and doctor still holds
- [ADR-0033: Scope-explicit local environment diagnostics](../../decisions/operations/diagnostics/0033-bounded-environment-doctor.md)
- [ADR-0071: Doctor checks for search-rollout operational sources](../../decisions/search/rollout/0071-search-rollout-operational-doctor.md)
- [ADR-0072: Explicit doctor execution scope](../../decisions/operations/diagnostics/0072-explicitly-scoped-doctor.md)
- [ADR-0073: Doctor recovery guidance without automatic repair](../../decisions/operations/diagnostics/0073-bounded-doctor-recovery-guidance.md)
- [ADR-0074: Dependency-separated doctor scope plans](../../decisions/operations/diagnostics/0074-doctor-scope-execution-plans.md)
- [ADR-0075: Versioned doctor-report compatibility contract](../../decisions/operations/diagnostics/0075-versioned-doctor-report-contract.md)
- [ADR-0076: Versioned Trace-Report Compatibility Contract](../../decisions/operations/trace/0076-versioned-trace-report-contract.md)
- [ADR-0077: Bounded trace source reads that expose truncation](../../decisions/operations/trace/0077-bounded-trace-source-reads.md)
- [ADR-0078: Snapshot-bound local trace cursor pages](../../decisions/operations/trace/0078-snapshot-bound-local-trace-pages.md)
- [ADR-0079: Explicit trace-page event-type filters](../../decisions/operations/trace/0079-explicit-trace-page-event-filter.md)
- [ADR-0080: Shared diagnostics-report compatibility boundary](../../decisions/operations/diagnostics/0080-shared-diagnostics-report-compatibility.md)
- [ADR-0081: Trace default-output transition contract](../../decisions/operations/trace/0081-trace-output-mode-deprecation.md)
- [ADR-0082: Machine-readable trace capabilities](../../decisions/operations/trace/0082-machine-readable-trace-capabilities.md)
- [ADR-0083: Trace default-transition compatibility fixture](../../decisions/operations/trace/0083-trace-default-transition-fixture.md)
- [ADR-0084: 0.1.0 bounded trace default](../../decisions/operations/trace/0084-trace-bounded-default-release.md)
