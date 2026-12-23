# ADR-0916: Release derived-state copies no undo can use

Status: `accepted`  
Date: 2026-12-23  
Amends: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (what a backup keeps until the date its notice names)  
Related: [ADR-0213](0213-deletable-derived-state-boundary.md) (derived state is rebuildable), [ADR-0708](../../knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) (command-run effects stay in the working tree with a backup), pli_8cbfb68afc0d8efd5f50fa75

## Context

Lervo copies every path of an effect before it writes, so `lervo state restore <backup-id>` can undo the effect. A sealed copy is kept for 30 days, whatever the count, because a notice may have named that date.

`lervo migrate knowledge` is such an effect. Each refresh rewrites the same projections under `.lervo/state/`, and each kept a full copy of them. On 2026-12-23 one repository held 58 backups with 1,226 MB of stored files. 1,216 MB of that was derived state, written by 54 refreshes in 21 days.

Most of those copies could not be used. A restore needs every path to still hold what its effect wrote, and otherwise refuses with `restore_conflict`. Once a later refresh rewrites a projection, no restore can use the earlier copy of it. It also blocked the undo of everything else in the same backup.

## Decision

When an effect is sealed, Lervo looks at the sealed backups from the newest to the oldest. It releases a stored file under `.lervo/state/` when either holds:

- a later sealed effect wrote the same path with other content;
- its own effect left the path as it was.

A released entry leaves the manifest first, and then its bytes are deleted. `releasedDerivedPaths` in the manifest counts them.

- **Everything outside `.lervo/state/` stays** for its full window. It may hold uncommitted edits.
- **Derived state that no later effect rewrote stays**, so the undo of the last writer still covers it.
- **A backup that is still `taken` is not touched.** Its effect may be running and may need every byte to roll back.
- **An unreadable backup is kept** for inspection, as before.

A restore puts back what the backup still holds, leaves the released projections as they are, and says how many. Before this decision the same restore was refused. A backup that holds nothing but released entries is still refused with `restore_conflict`.

The rule reads where a path is and what was written there. It names no command, so any effect that rewrites derived state is bounded in the same way.

## Alternatives

- **A size limit or a shorter window for all backups.** It would break undos that a notice promised.
- **No backup for a knowledge refresh.** A refresh that fails part-way is put back from it, and it also writes documents that may hold uncommitted edits.
- **Delete the old copies by hand.** The next refreshes would fill the space again.

## Consequences

- Each derived path has one stored copy from its last change, however many refreshes run. The total follows the size of the current projections, not the number of refreshes.
- Copies of documents still add up within 30 days. In the repository above they were 10 MB.
- The first effect sealed after the upgrade releases the copies that earlier versions left. A repository where no such effect runs keeps them until the 30 days and the count bound remove them.
- An earlier CLI reads these manifests. It ignores `releasedDerivedPaths`, and it reports a restore of 0 paths for a backup that holds nothing else.

## Verification

`apps/cli/test/effect-backup-retention.test.ts` covers repeated refreshes, a refresh that changes nothing, the undo of an earlier effect after a later refresh, an undo with nothing left, derived state with one writer, and a running effect. A read-only pass over the backups above with this rule released 1,189 MB of the 1,216 MB.
