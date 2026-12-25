# ADR-0916: Store a backup copy as its difference from what the effect wrote

Status: `accepted`  
Date: 2026-12-23  
Amends: [ADR-0561](../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (how a backup keeps the bytes its undo needs)  
Amended by: [ADR-0933](0933-keep-no-copy-of-a-refresh-that-lervo-can-rebuild.md) (which effects keep a backup after they end)  
Related: [ADR-0708](../../knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) (command-run effects stay in the working tree with a backup), pli_8cbfb68afc0d8efd5f50fa75

## Context

Lervo copies every path of an effect before it writes, so `lervo state restore <backup-id>` can undo the effect. A sealed copy is kept for 30 days, whatever the count, because a notice may have named that date.

`lervo migrate knowledge` is such an effect. Each refresh rewrites the same large projections under `.lervo/state/`, and each kept a full copy of them. On 2026-12-23 one repository held 58 backups with 1,226 MB of stored files, 54 of them from refreshes in 21 days.

Two neighbouring copies are almost the same. In the last pair of a 25.7 MB file, 47 of 84,260 rows differed. A restore also refuses with `restore_conflict` unless every path still holds what its effect wrote. That content is therefore always at hand when a copy is needed.

## Decision

A sealed backup stores a large copy as its difference from what the effect wrote. A restore applies the difference to the file in place.

- **When.** After an effect in the working tree is sealed, Lervo shrinks the whole copies of sealed backups, oldest first, at most 8 backups for each effect. This includes copies that earlier versions left. A copy under 64 KB stays whole.
- **What it is compared with.** The content the effect wrote is still in the file, or a later backup copied it. When neither has it, the copy stays whole.
- **Order of writes.** Lervo writes the difference, checks that it gives back the recorded hash, writes the manifest, and only then deletes the whole copy.
- **Clean-up.** Each pass first removes the copies that a sealed manifest does not name. A stop after the manifest, or a whole copy that could not be deleted, therefore leaves nothing that a later pass misses.
- **One pass at a time.** A pass holds a lock for the repository and reads every manifest under it, so no pass writes over a manifest that another has changed. A second pass shrinks nothing and reports `backup_compaction_busy`. The lock of a process that has ended is taken over.
- **A running effect.** A backup that is still `taken` keeps its whole copies, because its effect may need them to roll back.
- **A failure.** The effect has already succeeded, so a backup that cannot shrink keeps every copy its manifest names. The command still names its undo, and reports how many backups stayed large and the failure code. The next effect tries again.
- **A restore.** It reads and checks every copy before its first write. A missing or damaged copy fails with `backup_damaged` and changes nothing. A restore does not wait for a pass: when the manifest changed while it read the copies, it starts again with the new one.

No undo is given up, and the conditions of a restore stay as they were. It puts back all paths of an effect or none, so files of two generations are never mixed.

A manifest that names a difference has `schemaVersion` 2. An earlier CLI answers `backup_missing` for it and changes nothing.

## Alternatives

- **Release derived-state copies once a later effect rewrote the path.** Undoing the later effect first makes the earlier undo valid again, so this gives up undos that a notice promised. It would also restore part of an effect.
- **A size limit or a shorter window for all backups.** It breaks undos that a notice promised.
- **Chunks shared between backups.** The backups above would still take 214 to 513 MB, and shared chunks need garbage collection.
- **A zstd patch from Node.** The CLI supports Node versions whose `node:zlib` has no zstd.
- **No backup for a knowledge refresh.** A refresh that fails part-way is put back from it, and it also writes documents that may hold uncommitted edits.

## Consequences

- Each refresh adds about the size of its change instead of the size of the projections.
- Copies under 64 KB still add up within 30 days. In the repository above they are 12 MB.
- An effect that failed and was put back keeps its whole copies until the count bound of 16 removes it.
- A copy stays whole while something other than a backed-up effect has changed the file and no backup holds what the effect wrote.
- When someone edits a file of 64 KB or more by hand after the effect, its earlier bytes can no longer be taken from the backup folder by hand. `lervo state restore` already refused that case.
- After a return to an earlier CLI, the undo of a shrunk backup needs the newer CLI again. The earlier CLI keeps such a backup and does not prune it.

## Verification

- `apps/cli/test/effect-backup-delta.test.ts` covers the encoding with edge cases and scattered edits.
- `apps/cli/test/effect-backup-compaction.test.ts` covers repeated refreshes undone in reverse order, created and removed files, overlapping effects, an undo refused as a whole, a backlog, a missing base, a running effect, the manifest version, damaged copies, and a backup that cannot shrink.
- `apps/cli/test/effect-backup-overlap.test.ts` covers a pass that stopped before the deletion, a deletion that failed, two passes at once, and a restore during a pass.
- On clones of the real backups of five repositories in a temporary folder, stored files went from 1,226.2 to 14.7 MB, 72.7 to 0.8 MB, 14.2 to 0.1 MB, 11.8 to 5.5 MB, and 0.7 to 0.1 MB. The largest took 7 passes of 0.7 to 1.7 seconds each. A pass with nothing left to shrink took 0.2 seconds.
