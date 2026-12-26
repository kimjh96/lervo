# ADR-1008: Name the error under a hook's failure

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0531](0531-bound-terminal-hooks-and-retain-degraded-context.md) (a failure also names the error under its reason)
Related: [ADR-0635](0635-never-block-a-prompt-over-hook-input-lervo-cannot-read.md), [ADR-0759](../../../distribution/0759-converge-the-event-writer-target-on-the-newest-schema-its-release-reads.md), [ADR-0772](0772-time-each-stop-operation-under-its-own-stage.md), [`execution.stages.observed`](../../../../specifications/execution/events-and-privacy/event-envelope-compatibility/payload-contracts/execution-stages-observed.md)

## Context

ADR-0531 gave a failed terminal hook a closed `failureReason`. The reason names the boundary that failed, not what failed there. Every error of a stage became the stage's reason, and the error itself was dropped in `terminal-hook-budget.ts`.

From 2026-12-20 to 2026-12-26, one repository on this Mac recorded 168 `knowledge_inspection_failed` prompts and 81 `event_persistence_failed` stops among 8,626 stage observations. Another recorded 152 `knowledge_inspection_failed` prompts among 384. A busy database, a diverged workstream, and a snapshot that was not cached all read the same, so no record could say which of them happened. `hook_input_invalid`, recorded 128 times in a third repository, covered sixteen different refusals in the same way.

## Decision

1. **A failure carries the identity of the error under its reason.** `execution.stages.observed` gains an optional `failureCause` beside `failureReason`:
   - `code`: the first identifier code along the error and its causes, or `null` when none of them carried one. `null` means the cause is unknown.
   - `errorName`: the class name of the error that carried the code, or of the outer error when none did.
   - `resultCode`: SQLite's own result code, because every SQLite error shares `ERR_SQLITE_ERROR`.
   - `inspection`: on a `Stop`, the code of the lifecycle issue that reported the failure.
2. **It holds names and numbers only.** A name or code outside `[A-Za-z0-9_.-]{1,64}` is left out. No message, path, stack, prompt, or credential is recorded, as ADR-0531 requires of the reason.
3. **No error, no cause.** A deadline has no error under it, and a snapshot error's code already is the reason. Both record the reason alone.
4. **The reasons do not change.** `failureReason` keeps its codes and its meaning, so earlier counts stay comparable, and a hook's answer stays the same.
5. **Each refusal of hook input has its own code.** The checks of ADR-0635 throw `TerminalHookInputError`, whose code names the check. The reason stays `hook_input_invalid`.
6. **Event schema 33 carries the field.** Schemas 1 through 32 refuse it. A writer below 33 records the reason alone. Under ADR-0759, the release that ships the readers of 33 raises the writer target.

## Consequences

- A count of failed hooks can be split by cause. Records written before schema 33 stay unknown; they are not filled in later.
- An error without a code shows as `code: null` with its class name. Such a count is the list of errors that still need a code.
- A lifecycle issue's `cause` does not take part in its attention item ID, so an item stays the same item when its cause changes between tries.
- The rollback floor becomes the first release that reads 33.

## Not covered

- A failure to record the failure still leaves no record. Storage that refuses the event cannot hold its reason, as ADR-0531 states.
- When several concurrent operations fail, the first error is recorded.
- This decision fixes none of the causes. It makes them countable.

## Verification

- `apps/cli/test/terminal-hook-failure-cause.test.ts`: planted errors under one reason stay apart through the hook command, and every refused input has its own code.
- `apps/cli/test/terminal-stop-hook-failures.test.ts`: the inspection, checkpoint, and capture failures of a `Stop`.
- `apps/cli/test/terminal-stage-persistence-delivery.test.ts`: the writer boundary at schema 33.
- `packages/schemas/test/hook-failure-cause.test.ts`: the field's shape, and the envelope versions that refuse it.

The split of real failures by cause is unknown until a release with schema 33 is installed and its records are counted.
