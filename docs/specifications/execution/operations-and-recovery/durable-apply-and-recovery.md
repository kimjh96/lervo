# Durable Apply and Recovery

The owner-only journal validates the plan and current bytes, stages outputs, backs up originals, publishes or deletes, lints, commits the event, then cleans backups and empty parents.

Pre-commit failure restores originals. Post-commit cleanup failure preserves outputs and requires recovery. Interrupted transactions block mutation. Rollback recreates only parents pruned by that transaction before restoring exact backups, including deleted shards and moved documents.

## Saves made during a write

A person can save a file while the transaction moves or publishes it. `applyDurableKnowledgeOperations` (`packages/repository-knowledge/src/durable-apply.ts`) deletes only bytes that it planned to replace or wrote itself. `packages/repository-knowledge/src/materialization-originals.ts` holds this rule, and `packages/repository-knowledge/src/file-placement.ts` holds the two moves it is built on:

- Each original is moved into the transaction folder first, and its bytes are compared after the move and again before the write is recorded. A difference stops the write with `knowledge_plan_stale` and undoes it.
- An output is put in place by a hard link, which never replaces a file. A save that is already there stays, and the write stops the same way.
- Undoing takes out an output only when it still holds what Lervo wrote. A newer save stays, and the original is not put over it. A moved file goes back to its old place with whatever it holds.
- An operation that had not begun is left alone, whatever its file holds.
- After a recorded write, the originals are compared once more before they are deleted. An editor that had a file open writes there, so such a save goes back to its place.
- If the place already holds another save, both are kept. The older one goes to `.lervo/state/knowledge/kept-save-*/`, outside the transaction, so later writes are not blocked. The error names that file. Its code is `knowledge_finalization_failed` after a recorded write and `knowledge_rollback_failed` after an undone one.

Recovery of an interrupted transaction follows the same rule, also when an earlier recovery was cut off. Outputs are compared with the plan before the write is recorded. Recovery of a recorded write therefore does not refuse when an output differs later: that difference is a person's save, and it stays. If an original is neither in the transaction folder nor in its place, recovery stops with `knowledge_rollback_failed` and keeps the transaction.

Two cases are not covered. Bytes that an open editor writes after the last comparison are lost. On a disk without hard links, Lervo looks first and then moves, so a save between the two is not caught.

`packages/repository-knowledge/test/durable-apply-person-save.test.ts` covers these cases. The writer for structural pages follows [the same rule](../../../specs/repository-knowledge-compilation/structural-publication/compilation-and-publication/publication-lifecycle.md#saves-made-during-a-write).

## Adverse conditions

The adverse-condition safety specification defines the common effect inventory, exact completion/rollback/recovery projection, cancellation and backpressure bounds, telemetry field registry, threat model, capacity and retention profiles, and compatibility rehearsals. External uncertainty is never an automatic retry signal.
