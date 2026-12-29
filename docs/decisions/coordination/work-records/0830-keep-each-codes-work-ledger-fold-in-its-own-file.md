# ADR-0830: Keep each code's work ledger fold in its own file

Status: `accepted`
Decision date: 2026-12-18
Amends: [ADR-0826](0826-keep-the-work-ledger-fold-as-rows-read-by-key.md) (sections 1 and 6)
Amended by: [ADR-1104](kept-folds/1104-name-the-work-ledgers-fold-by-its-rules.md) (bundles with the same fold rules share one identity and one file)
Related: [work records: a kept fold](../../../specifications/knowledge/work-records.md), `pli_e601212c`

## Context

ADR-0826 kept the work ledger fold as rows in one file, `<data directory>/work-ledger/fold.sqlite`, whose `fold_meta` named the code that wrote the rows. A process with a different code identity read no head from the file, and its next keep had no base, so it cleared every row and kept its own.

The CLI and the terminal hook runtime are two bundles of one release. The identity is a digest of the fold modules' paths, sizes, and change times. In a bundle every module is the bundle file, so the two identities differ. Both processes keep folds: the core, a long-lived CLI process, and the hooks' context server.

The core adopts a head and then reads rows by key. When a keep of the hooks' read cleared the rows, every lookup of the core's ledger answered nothing. `WorkDeliveries.recorded()` then found no called revision for any record, and each start of the core wrote `plan.work.called` again for calls already recorded.

On 2026-12-18 the owner's store showed this:

- the file's `fold_meta` named the hook runtime's identity, not the CLI's;
- all 34,005 rows were kept at one head, seq 322,143, which only a keep with no base does;
- 58 of the 717 `plan.work.called` rows written since 2026-12-17 repeated a recorded revision, and a delivery between them explained 1;
- the repeats came in two starts of the core: 26 at 04:36Z and 30 at 05:18Z.

## Decision

1. Each code keeps its own file, `<data directory>/work-ledger/fold-<code>.sqlite`, where `<code>` is the 64 hexadecimal digits of its identity. A keep never touches the rows another code reads.
2. A process that may write removes another code's file, its `-wal` log, and its `-shm` file when none of the three was written for 24 hours and no connection holds the file. It removes the previously shared `fold.sqlite` in the same way. A file name that names no code identity is never removed.
   - A file's time shows only writes, and a process that only reads writes nothing, so the time alone is no evidence that the file is unused. A connection to a database in write-ahead log mode holds a shared lock on it while open, even when idle. Before removing a file, the process tries an exclusive lock on it without waiting. A refused lock means a process holds the file, and the file stays.
   - Bora's review of #1783 found the earlier rule removing the file of a long-lived core that had only read for a day.
3. A process can still lose its file, for example one that opens it between the lock check and the removal. Such a process finds the path gone at its next read or keep and closes its rows. A ledger it read from those rows looks values up there by key, so it folds that ledger again from the store before it keeps (ADR-0826, section 6). Before this, its keep was `unencodable`, and every read threw `statement has been finalized` for up to 30 minutes.
4. `fold_meta` still names the code, so a file whose name and identity disagree is read from the start, as before.
5. A process with no code identity keeps no fold and notes `no_code_identity`, as before.

## Rejected alternatives

- **Give the CLI and the hook runtime one identity.** The two bundles differ in content, and an identity that ignores content would let one release read rows another release's code wrote. One identity would also make the two processes share one fold again, so a keep of either would still decide what the other reads.
- **Keep heads per code in one file.** Every keep prunes rows that no readable head needs. Per-code heads in one file make each prune a decision across codes, and a fault in one code's keep reaches the other's rows.

## Consequences

- One release keeps two folds, one per bundle, so the store's events are folded twice. Each fold costs what it did before.
- After an install, the old release's files stay for 24 hours, then the first process that may write removes them.
- A core that runs across an install keeps its file while it runs, whatever the file's age. A file it loses anyway costs it one read of the store.

## Verification

- `leaves the rows a read takes from when a read of other code keeps its own (pli_e601212c)` in `work-ledger-kept-fold.test.ts`. With one shared file it fails: the read's `called` map is empty.
- `removes another code's fold file once nothing has written it for a day` checks the 24-hour bound on each part and that a name with no code identity stays.
- `removes no fold file a process holds, and a read whose file went folds again from the store` repeats Bora's steps. Without the lock check, the held file is removed. Without the refold, the keep is `unencodable`.
- After the release, a restart of the installed core writes 0 repeat `plan.work.called` rows (`pli_e601212c`).
