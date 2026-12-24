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
- If the place already holds another save, both are kept. The older one goes to `.lervo/state/knowledge/kept-save-*/`, outside the transaction, so later writes are not blocked. It keeps its repository path under that folder. The error names the file. Its code is `knowledge_finalization_failed` after a recorded write and `knowledge_rollback_failed` after an undone one.
- The error is told once, and only to whoever ran that write or recovery. The [`knowledge_save_kept`](../operating-attention/report-contract.md) attention item reads the folders instead (`packages/repository-knowledge/src/kept-saves.ts`), so it names the save to the owner also after a second recovery and after background convergence, until the owner deletes the kept file.
- Before a save is placed in its folder, `.lervo-kept-save.json` is written there with the save's repository path. The list names only that path, so a file that another program adds, such as Finder's `.DS_Store`, is not taken for a save. When that record is missing or unreadable, the list names every file in the folder, because hiding a save would be worse.

Recovery of an interrupted transaction follows the same rule, also when an earlier recovery was cut off. Outputs are compared with the plan before the write is recorded. Recovery of a recorded write therefore does not refuse when an output differs later: that difference is a person's save, and it stays. If an original is neither in the transaction folder nor in its place, recovery stops with `knowledge_rollback_failed` and keeps the transaction.

Two cases are not covered. Bytes that an open editor writes after the last comparison are lost. On a disk without hard links, Lervo looks first and then moves, so a save between the two is not caught.

`packages/repository-knowledge/test/durable-apply-person-save.test.ts` covers these cases. The writer for structural pages follows [the same rule](../../../specs/repository-knowledge-compilation/structural-publication/compilation-and-publication/publication-lifecycle.md#saves-made-during-a-write).

## Clean-up

A settled transaction ends with one rename: its folder moves from `materialization-transaction` into a new `.materialization-finished-*` folder beside it, and only then are its files deleted (`packages/repository-knowledge/src/transaction-disposal.ts`). A clean-up that is cut off leaves one of two states:

- Before the rename, the whole transaction is there with its journal, and recovery settles it again.
- After the rename, no transaction is there, so no write is blocked. The next clean-up deletes what is left of the finished folder.

A write is prepared in a `.materialization-preparing-*` folder, which one rename turns into the transaction. A write killed before that rename leaves the folder, and it blocks nothing. The clean-up of the next write or recovery deletes it. That clean-up holds the repository's exclusive source gate, so no live write owns the folder.

The journal is read and replaced by `packages/repository-knowledge/src/materialization-journal.ts`. Parent folders are created and pruned by `packages/repository-knowledge/src/safe-parent-directories.ts`.

A transaction folder that an earlier version left half deleted, without its journal, still stops with `knowledge_recovery_invalid`.

## Adverse conditions

The adverse-condition safety specification defines the common effect inventory, exact completion/rollback/recovery projection, cancellation and backpressure bounds, telemetry field registry, threat model, capacity and retention profiles, and compatibility rehearsals. External uncertainty is never an automatic retry signal.
