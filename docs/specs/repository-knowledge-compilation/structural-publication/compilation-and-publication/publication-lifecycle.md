# Bounded Publication Lifecycle

Navigation obeys entry and UTF-8 byte limits. New topics create files; empty categories create no paths.

Refresh computes the complete desired set and deletes obsolete output only when the prior generation, or a write that was killed, records its current hash. Edited or unrecorded output conflicts. Cleanup removes empty generated parents.

`.lervo/state/knowledge/current/structural/manifests/current.json` records structural ownership. Refresh replaces it and deletes exact-hash legacy structural manifests and structural outputs during schema-2 migration, preserving semantic manifests and immutable review and evidence.

## Saves made during a write

A person can save a page while Lervo writes it. `applyKnowledgeMigrationPlan` (`packages/repository-knowledge/src/apply.ts`) deletes only bytes that it planned to replace or wrote itself. `packages/repository-knowledge/src/guarded-file-swap.ts` holds this rule:

- Each file to replace or delete is moved aside first, and its bytes are compared after the move. A new page is put in place by a hard link, which never replaces a file. On a disk without hard links, Lervo looks first and then moves, so a save between the two is not caught.
- When a move or a link reports a failure and the disk cannot be read either, the write stops, and the undo looks at the disk again. A file that did reach the aside folder goes back. A new page whose staged file is gone, or is the same file as the page, was placed by Lervo and is taken out (`packages/repository-knowledge/test/file-placement-faults.test.ts`).
- If a save is found before the write is recorded, the write stops with `knowledge_plan_stale` and is undone. The save stays.
- Undoing takes out a page only when it still holds what Lervo wrote. A newer save stays, and the old page is not put over it.
- The files moved aside are compared once more before they are deleted. An editor that had the old page open writes there, so such a save goes back to its place, also after a successful write. The next plan then treats the page as a person's.
- If the place already holds another save, both are kept. The error names the file under `.lervo/state/knowledge/` that holds the older one. Its code is `knowledge_finalization_failed` after a recorded write and `knowledge_rollback_failed` after an undone one.

The command around this write undoes itself by [the same rule](../../../../specifications/execution/operations-and-recovery/durable-apply-and-recovery.md#saves-made-while-an-effect-around-the-write-runs).

Bytes that an open editor writes after that last comparison are lost.

## A write that was killed

Each write works in a folder of its own, `.lervo/state/knowledge/apply-<pid>-<random>`. A process killed during the write leaves it there. `packages/repository-knowledge/src/unfinished-structural-writes.ts` holds what follows from it:

- After the last file is staged and before the first one is swapped, the write puts `writes.json` in its folder: `schemaVersion` 1 and `files`, each with a repository-relative `path` and the `hashes` of its bytes that are Lervo's. Those are the planned bytes, and the replaced bytes when the plan knows them as Lervo's own. It holds no document text and stays on this device.
- The next plan reads these records beside the manifests (`packages/repository-knowledge/src/recorded-generations.ts`). It replaces or deletes the bytes they name, so it ends the work even when the manifest was already swapped, was missing, or the documents changed again. Bytes that no record names are a person's, as before.
- After a write succeeds, it deletes the folders whose process has ended. It keeps one that holds bytes its record does not name, because that can be the only place of someone's save. `keptStructuralWriteFolders` lists those, and the resident's log names each one's path at every look (ADR-1139). Delete the folder once you took what you need.
- A folder without the record belongs to a write that swapped nothing, so it is deleted too. A record that cannot be read grants nothing, and its folder stays.
- Folders named `apply-<random>` come from CLI 0.111.7 and earlier. They have no record, so nothing deletes them, and no line in the resident's log names them. Look for them by hand, and delete one once you took what you need.

`packages/repository-knowledge/test/structural-write-person-save.test.ts`, `packages/repository-knowledge/test/guarded-file-swap.test.ts`, `packages/repository-knowledge/test/file-placement-faults.test.ts`, and `packages/repository-knowledge/test/unfinished-structural-writes.test.ts` cover these cases.
