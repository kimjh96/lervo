# Durable Apply and Recovery

The owner-only journal validates the plan and current bytes, stages outputs, backs up originals, publishes or deletes, lints, commits the event, then cleans backups and empty parents.

Pre-commit failure restores originals. Post-commit cleanup failure preserves outputs and requires recovery. Interrupted transactions block mutation. `lervo knowledge materialize --recover` settles one, and so does a start of a project (`lervo init`, `lervo project add`) before it installs the hooks ([terminal integration](../provider-adapters/terminal-integration.md)); background work never does in a checkout. In the knowledge store's own view it does, because no person saves there ([ADR-1146](../../../decisions/knowledge/maintenance/cycle-observation/1146-settle-a-write-that-stopped-in-the-knowledge-view-and-keep-the-views-state.md)). An apply that fails tells its caller through `onWritesKept` when its writes are still in place, so a caller with its own backup undoes only those. Rollback recreates only parents pruned by that transaction before restoring exact backups, including deleted shards and moved documents.

## Saves made during a write

A person can save a file while the transaction moves or publishes it. `applyDurableKnowledgeOperations` (`packages/repository-knowledge/src/durable-apply.ts`) deletes only bytes that it planned to replace or wrote itself. `packages/repository-knowledge/src/materialization-originals.ts` holds this rule, and `packages/repository-knowledge/src/file-placement.ts` holds the two moves it is built on:

- Each original is moved into the transaction folder first, and once every output is in place, before the write is recorded, its bytes are compared. A difference stops the write with `knowledge_plan_stale` and undoes it.
- An output is put in place by a hard link, which never replaces a file. A save that is already there stays, and the write stops the same way.
- The disk decides whether a move or a link was made, not the error it reported. An output whose old name could not be removed is in its place, so an undo takes it out. When the disk cannot be read either, the write fails with that error, and the undo looks at the disk again (`packages/repository-knowledge/test/file-placement-faults.test.ts`).
- Undoing takes out an output only when it still holds what Lervo wrote. A newer save stays, and the original is not put over it. A moved file goes back to its old place with whatever it holds.
- An operation that had not begun is left alone, whatever its file holds.
- After a recorded write, the originals are compared once more before they are deleted. An editor that had a file open writes there, so such a save goes back to its place.
- If the place already holds another save, both are kept. The older one goes to `.lervo/state/knowledge/kept-save-*/`, outside the transaction, so later writes are not blocked. It keeps its repository path under that folder. The error names the file. Its code is `knowledge_finalization_failed` after a recorded write and `knowledge_rollback_failed` after an undone one.
- The error is told once, and only to whoever ran that write or recovery. The [`knowledge_save_kept`](../operating-attention/report-contract.md) attention item reads the folders instead (`packages/repository-knowledge/src/kept-saves.ts`), so it names the save to the owner also after a second recovery and after background convergence, until the owner deletes the kept file.
- Before a save is placed in its folder, `.lervo-kept-save.json` is written there with the save's repository path. The list names only that path, so a file that another program adds, such as Finder's `.DS_Store`, is not taken for a save. When that record is missing or unreadable, the list names every file in the folder, because hiding a save would be worse.

Recovery of an interrupted transaction follows the same rule, also when an earlier recovery was cut off. Outputs are compared with the plan before the write is recorded. Recovery of a recorded write therefore does not refuse when an output differs later: that difference is a person's save, and it stays. If an original is neither in the transaction folder nor in its place, recovery stops with `knowledge_rollback_failed` and keeps the transaction. An original that is in its place needs no undo, also when the plan writes the bytes the file already holds, so that the original and the output look the same.

Two cases are not covered. Bytes that an open editor writes after the last comparison are lost. On a disk without hard links, Lervo looks first and then moves, so a save between the two is not caught.

`packages/repository-knowledge/test/durable-apply-person-save.test.ts` and `packages/repository-knowledge/test/file-placement-faults.test.ts` cover these cases. The writer for structural pages follows [the same rule](../../../specs/repository-knowledge-compilation/structural-publication/compilation-and-publication/publication-lifecycle.md#saves-made-during-a-write).

## Saves made while an effect around the write runs

Commands such as `lervo migrate knowledge --apply` run a durable write inside a wider effect, which undoes itself when a later step fails.

The outer undo runs only when the failed effect left writes of its own in place. Each effect gets a port, `onWritesKept` (`EffectApply` in `packages/repository-knowledge/src/planned-write-undo.ts`), and calls it once its writes stay: after a durable write was recorded or interrupted, or after its own last write. An effect that fails without that call wrote nothing or already put its own writes back. Lervo then changes no file and reports the effect's own error. When a write that put itself back finds a save made meanwhile, its error names that path, because no undo around it will. A path that could not be read is named apart, because nobody knows whether it holds a save. This matters when another process has landed the very bytes the effect planned: they are that process's result, and a comparison of bytes cannot tell them from Lervo's.

The backup is deleted then, unless it holds the only copy of something. A person can save over what the effect wrote before the effect takes it back, and the earlier content is then nowhere else. So Lervo looks at every backed-up file: when one holds neither its earlier content nor the planned content, or cannot be read, the backup stays for its usual time. The error names the backup, those paths, and the command that brings the content back once the save is moved away. The same is told when an undo from the backup left a save in place.

The undo that does run follows the same rule. An effect says beforehand what it writes to each path. Its undo puts a path back only while the path still holds exactly that, or holds nothing. Anything else is a save made meanwhile: it stays, and the error names the path after its own message. The error keeps its code.

- `packages/repository-knowledge/src/planned-write-undo.ts` holds the rule and undoes one set of paths. `lifecyclePlannedWrites` in `packages/repository-knowledge-runtime/src/lifecycle-plan-scope.ts` reads the planned content from a lifecycle plan, and refuses a plan that does not say it.
- `apps/cli/src/working-tree-effect.ts` and `apps/cli/src/terminal-integration-stage.ts` undo a failed effect in the working tree through `apps/cli/src/effect-backup-undo.ts`. The backup's manifest reads `restored` only when every path went back.
- `packages/repository-knowledge-runtime/src/knowledge-effect-guard.ts` undoes an effect that lands as a commit, when it throws or its commit does not land.

Five cases are not covered. After an effect that left some of its writes, another process's file with exactly the planned bytes is put back like Lervo's own. A planned file that a person deletes meanwhile is put back. Bytes that an open editor writes into a file after it was moved aside and compared are lost. On a disk without hard links, a save between the look and the move is not caught. A change of only a file's mode is not reset. When the undo itself is cut off, `.lervo/state/knowledge/undo-*` stays, because it may hold the only copy of a save.

Before its first move, an undo writes `.lervo-undo.json` into that folder: each path and what the effect had written there. `lervo state restore` reads every such folder and names each file in it that is not what the effect wrote, with its path, also when it refuses the restore. With `--json` they are `heldSaves`; `path` is null when the record cannot be read. A file whose content is also in its place is not named. A folder, file, or place that cannot be read counts as a save and is named; it hides neither the other saves nor the command's own answer. The command deletes none of them: the owner takes what is needed and deletes the file. Apart from the refusals below, nothing else names such a save, so it is told only when someone runs the restore.

`lervo state reset --apply`, and restoring the state such a reset moved away, would remove these folders and the `kept-save-*` ones. Both therefore refuse with `person_save_held`, name the saves, and change nothing while one is there (`apps/cli/src/held-saves.ts`).

An undo writes the old content next to the path before it takes the written file out, so a full disk leaves the path as it was. An undo that is cut off between those two moves leaves one path absent, and the backup still reads `taken`. `lervo state restore <backup-id>` then puts every path back: for such a backup an absent file is no conflict.

`apps/cli/test/working-tree-effect-save.test.ts`, `packages/repository-knowledge-runtime/test/lifecycle-effect-hold.test.ts`, `apps/cli/test/state-restore-cut-undo.test.ts`, `packages/repository-knowledge/test/planned-write-undo.test.ts`, `packages/repository-knowledge-runtime/test/knowledge-effect-guard.test.ts`, and `packages/repository-knowledge-runtime/test/lifecycle-planned-writes.test.ts` cover this.

## Clean-up

A settled transaction ends with one rename: its folder moves from `materialization-transaction` into a new `.materialization-finished-*` folder beside it, and only then are its files deleted (`packages/repository-knowledge/src/transaction-disposal.ts`, tested by `packages/repository-knowledge/test/transaction-disposal.test.ts`). A clean-up that is cut off leaves one of two states:

- Before the rename, the whole transaction is there with its journal, and recovery settles it again.
- After the rename, no transaction is there, so no write is blocked. The next clean-up deletes what is left of the finished folder.

A write is prepared in a `.materialization-preparing-*` folder, which one rename turns into the transaction. A write killed before that rename leaves the folder, and it blocks nothing. The clean-up of the next write or recovery deletes it. That clean-up holds the repository's exclusive source gate, so no live write owns the folder.

The journal is read and replaced by `packages/repository-knowledge/src/materialization-journal.ts`. A write keeps to what recovery reads: a journal holds at most 20,000 operations and 16 MiB. A write whose journal would pass either at any phase is refused with `knowledge_source_limit_exceeded` before it changes a file, because recovery could not settle it after a crash. A write also asks the rules by which recovery reads a journal, such as the form of a plan's ID and one operation for each path, and one that breaks them is refused with `knowledge_journal_unrecoverable` before it changes a file, which waits for no recovery (`packages/repository-knowledge/test/materialization-journal.test.ts`). Parent folders are created and pruned by `packages/repository-knowledge/src/safe-parent-directories.ts`.

A transaction folder that an earlier version left half deleted, without its journal, still stops with `knowledge_recovery_invalid`.

## Adverse conditions

The adverse-condition safety specification defines the common effect inventory, exact completion/rollback/recovery projection, cancellation and backpressure bounds, telemetry field registry, threat model, capacity and retention profiles, and compatibility rehearsals. External uncertainty is never an automatic retry signal.
