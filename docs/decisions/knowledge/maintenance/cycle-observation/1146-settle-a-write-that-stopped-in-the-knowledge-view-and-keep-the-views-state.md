# ADR-1146: Settle a write that stopped in the knowledge view and keep the view's state

Status: `accepted`
Decision date: 2026-12-31
Amends: [knowledge store](../../../../specifications/knowledge/knowledge-store.md) (what happens to a view whose effect stopped part-way), [durable apply and recovery](../../../../specifications/execution/operations-and-recovery/durable-apply-and-recovery.md) (background work settles an interrupted write in its own view)
Related: [ADR-0444](../../repository/canonicalization/0444-serialize-knowledge-materialization-with-managed-runs.md), [ADR-0716](../../documents/freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md), [ADR-0932](../../documents/freshness/0932-check-a-lost-resident-range-from-the-covered-head.md), `pli_360df918f2691136ed024c6e`

## Context

Under store authority, background convergence writes in a view: a worktree of its own under the checkout's state. When a write there stopped part-way, the next turn removed the view and built it again. The reason given was that everything in a view can be rebuilt.

That is true of its files, not of its state. The document check keeps three things there that exist nowhere else: the revision it last checked, the suspicions it still has to ask about, and what the day has spent. After a rebuild the check took the new HEAD as its starting point. A scene showed the loss: a commit that made a document suspect, then a stopped write, then two checks. The first said `initialized`, the second `unchanged`, and neither named the document. No record said that a range was skipped.

A rebuild left no record either, so how often it happened cannot be counted afterwards. The views of three repositories on the owner's Mac were made on 2026-12-03 and never since. The views of five others were made between 2026-12-19 and 2026-12-26, weeks after their stores, and whether an earlier view stood there is unknown.

## Decision

1. **A write that stopped in the view is settled there.** The write's own record puts its files back, or finds them all in place, with the recovery that `lervo knowledge materialize --recover` uses. Results that earlier turns finished stay and are harvested.
2. **When its record cannot settle it, only the view's files go back.** They are checked out again from the base commit the view was built on, and untracked files go. The state that belongs to one checkout stays, also where the repository commits no `.lervo/.gitignore`. The write's record is removed last, so a stop in between does the same again. When another process has ended the write by then, nothing is put back.
3. **What says that a lost result was made goes with it.** Before the files go back, each freshness candidate that says it changed one of the files about to lose its change is superseded. Until then freshness takes the change as made and never makes it again. The other writers keep their own record. Normalization reads what is left to do from the documents and does it again, except after its obligation ended (see Consequences). Canonical integration keeps its results on a ref of its own; that it brings them back after such a reset was read in the code and not run.
4. **A write that is still running is left alone,** also when another process takes it over in between.
5. **Every settled write is counted** in `recoveries.json` beside the view's registration: how many were settled by their record, how many were put back to the base, and the time, the outcome, and the reason code of the last. `lervo knowledge freshness status` shows it. A count that does not read is shown as `knowledge_store_view_recoveries_unreadable` and never written over, because a new one from zero would claim fewer than there were.
6. **A view is removed only when its repository leaves store authority.**

`packages/repository-knowledge-runtime/src/knowledge-store-view-recovery.ts` settles and counts; `packages/repository-knowledge-runtime/src/knowledge-store-view-convergence.ts` calls it before the harvest. `packages/repository-knowledge-runtime/src/freshness-result-release.ts` supersedes the candidates, and `putViewFilesAt` in `packages/repository-knowledge-runtime/src/knowledge-store-view-files.ts` puts the files back, here and when the view moves to a new base. `packages/repository-knowledge/src/materialization-discard.ts` ends a write whose record cannot settle it. It must never be used for a checkout, where that record may hold the only copy of a person's save.

## Rejected alternatives

- **Rebuild the view and carry the check's state over.** Each file of state would need to be named in the code that rebuilds, and the next one added would be lost again.
- **Rebuild the view and record the skipped range as unknown.** It would be honest, but the open suspicions would still be gone, and the write's own record can undo it.
- **Keep the document check's state outside the view.** The suspicions speak of the view's revisions, and the other writers in the view keep their state there as well. Moving one of them leaves the same mistake for the rest.
- **Go back to the view's last commit instead of its base.** Freshness commits what it applies there, so its results would survive. But a view whose files already equal a new base keeps its old commit: on 2026-12-31 the last commit of five of the eight views on the owner's Mac was not their base. Its files would then read as changes against that base, and harvest would propose the old text.

## Consequences

- A change a person declined, in a document whose files go back, can be drafted once more. Harvest does not propose the same text again for the same base, so the person does not see it; a model's draft costs its calls once.
- `packages/repository-knowledge-runtime/test/knowledge-store-view-recovery.test.ts` stops a write in a real view and runs the next turn. Its first four scenes failed with the old rebuild: the document check goes on from where it was, finished results are harvested, an unreadable record puts the files back, and the count adds up. `packages/repository-knowledge/test/materialization-discard.test.ts` holds the order: the record goes last, stays when the files could not go back, and neither a running owner's write nor one that has ended is touched. `packages/repository-knowledge-runtime/test/knowledge-store-back-link.test.ts` and `packages/repository-knowledge-runtime/test/freshness-store-view-apply.test.ts` hold decision 3, for a line Lervo writes from a declaration or a comparison and for a text a model drafted.
- A normalization that ended as `current` is not made again right away. Discovery finds the ended obligation for the bytes the view is back at and opens no other, so the documents stay as they were before it until the content of the base changes, which gives the next obligation other bytes. This was seen in a test repository (`pli_12e0c50f51ec37a9c71dc6e2`), and the rebuild before this decision did the same. It is left so for two reasons. In a checkout the same bytes can mean that a person undid the work, and discovery cannot tell the two apart ([ADR-0600](../0600-rewind-an-obligation-whose-own-commits-were-undone.md), [ADR-0902](../admission/0902-open-another-obligation-when-a-repository-returns-to-superseded-bytes.md)). And it can only lose what was not harvested yet, and only when a write then stops and leaves a record that cannot settle it. A convergence turn, which is where a normalization ends, harvests after it ran, so that is one turn's work, or more when a harvest was held. A freshness turn and a back-link write leave their harvest to the start of the next turn. The `reset` count in `recoveries.json` shows how often that happened. If it rises, the reset itself, which knows that no person undid the work, is the place to open the obligation again.
- The count starts with this change. Earlier rebuilds stay unknown.
- A symbolic link in the place of the write's record is not followed. The turn fails with `knowledge_recovery_invalid` until someone removes the link.
- A view whose worktree was deleted by hand is not repaired by this decision.
