# Bounded Publication Lifecycle

Navigation obeys entry and UTF-8 byte limits. New topics create files; empty categories create no paths.

Refresh computes the complete desired set and deletes obsolete output only when the prior generation records its current hash. Edited or unrecorded output conflicts. Cleanup removes empty generated parents.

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

Bytes that an open editor writes after that last comparison are lost. A process killed during the write leaves the files moved aside in `.lervo/state/knowledge/apply-*`, and nothing deletes them.

`packages/repository-knowledge/test/structural-write-person-save.test.ts`, `packages/repository-knowledge/test/guarded-file-swap.test.ts`, and `packages/repository-knowledge/test/file-placement-faults.test.ts` cover these cases.
