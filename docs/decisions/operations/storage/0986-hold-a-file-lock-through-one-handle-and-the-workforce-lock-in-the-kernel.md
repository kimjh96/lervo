# ADR-0986: Hold a file lock through one handle, and the workforce lock in the kernel

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0205](../../execution/orchestration/0205-conflict-safe-repository-agent-workforce.md) (what holds the scheduler lock, and how a lock left behind is recovered), [ADR-0652](../../execution/providers/hooks/0652-refuse-a-write-lervo-could-not-check.md) (its decision 1: a refusal whose failure names a remedy shows the remedy instead of asking for a retry)
Amended by: [ADR-1002](crash-leftovers/1002-recover-the-initialization-and-organization-locks-and-staged-workforce-writes.md) (the lock's code is shared from `packages/project-storage`, and a leftover of this version is known by its second name)
Related: [ADR-0509](0509-install-the-sqlite-busy-handler-before-any-other-statement.md) (the connection every SQLite lock uses)

## Context

Two defects made Lervo's locks untrue in opposite directions.

**A lock nobody held stayed held.** The workforce's `scheduler.lock` and `graph-materialization.lock` were JSON files, created exclusively and removed at the end. After a crash, a file older than 60 seconds was removed only when it named an ended process on this host. Three leftovers were never recovered: an empty file (a crash between the creation and the write), a file whose process number another live process has now, and a file with a host name this host no longer has. Every assignment claim then ended `workforce_busy`, and with it every write that needs a claim, with no holder and no next step named. A review found this by reading the code and by placing such files. No such file was found in three repositories on the owner's Mac on 2026-12-26; how often it happened before is unknown.

**A lock somebody held was let go.** `withSqliteFileLock` created its file with an open and a close on every call, before SQLite opened it. POSIX drops every lock a process has on a file when the process closes any handle on it. A second caller in one process therefore gave the first caller's lock away: before the change, another process was refused while the first caller held the lock and got it once a second caller had asked. Three SQLite stores of repository knowledge did the same, and two more could do it in the moment they first created their file. How many updates were lost this way in the installed product was not measured.

## Decision

1. **A SQLite file is created only when it is missing, and never opened beside SQLite.** `createPrivateSqliteFile` and `createMissingSqliteFile` in `packages/sqlite-connection/src/private-file.ts` own this. The creation is synchronous, so no lock can be taken in the process before its handle closes. An existing file is only looked at. Where a directory or a link stands in its place, `createPrivateSqliteFile` refuses with `sqlite_path_not_regular_file`, which names the path and says to move it away; a caller that reports a failure passes that reason on. The file lock, the terminal runtime lock, the relation web, the decision comparisons, the node work admission, the repository source gate, the supervision leases, and the claim log use them.
2. **The kernel holds the workforce lock.** `packages/agent-workforce/src/workforce-lock.ts` takes a SQLite lock on `<lock>.sqlite` through `acquireSqliteFileLock`. The kernel lets it go when its holder dies, whatever the file beside it says.
3. **The JSON lock file stays, for earlier versions.** A session or resident that started before an upgrade knows only that file. The holder of the kernel lock publishes it whole, by linking a finished file into place, with `heldBy: "kernel"`. It can go one release after no process of a version without this decision runs on the host any more; until then it costs what the Consequences state.
4. **What a leftover file means follows from who wrote it.** The judge already holds the kernel lock.

   | The lock file                                                                      | Result                                        |
   | ---------------------------------------------------------------------------------- | --------------------------------------------- |
   | says `heldBy: "kernel"`                                                            | A leftover: removed at once, at any age.      |
   | is an earlier version's, up to 60 seconds old                                      | Held: `workforce_busy`.                       |
   | is an earlier version's, older, and names an ended process on this host            | A leftover: removed.                          |
   | is an earlier version's, older, and is empty, names a live process or another host | Not judged: stays, and `workforce_lock_left`. |

5. **Only the file that was judged is removed.** An earlier version may clear the same leftover and take the lock with its own file while this version decides. So the judge reads the file through one handle, moves whatever has the name aside in one step, and compares device, inode, modification time, and size. A different file is put back, never over a newer one, and the caller ends `workforce_busy`.
6. **`workforce_lock_left` is a failure of its own.** Its message names the holder, the time, the path, and the next step: remove the file when no Lervo process from before the last upgrade is at work. Lervo never takes such a file itself, because a live holder may have it. The error carries that text as its `remedy`, a field for any failure that trying again alone cannot lift, and a write hook's refusal shows it in place of the advice to try again. The `Stop` hook and the notice of an unchecked branch command add it to what they say. `apps/cli/src/claim-contract.ts` carries the remedy in a deferred decision, and `apps/cli/src/branch-claim-deferral.ts` writes the branch notice.

## Consequences

- A crash of this version leaves no lock that needs a person. Among processes of this version, a live holder's lock is not taken.
- **Beside an earlier version that still runs, two gaps stay.** The earlier version removes a leftover by name, so it can remove this version's live file; no change here can stop that. And when this version moved an earlier version's live file aside, the name is free until the file is put back a moment later: another earlier version can take the lock then, and a holder that lets go then leaves its file behind. That file is a leftover like any other. Measured with two separate processes that both ask at once for an hour-old leftover: an earlier version and this change without point 5 held the lock together in 90 of 600 rounds, with point 5 in 0 of 600, and two earlier versions in 5 of 300. The rounds do not show that the two gaps are closed, only that they were not hit. Both end when no earlier version runs.
- **An earlier version that takes the lock without a rest starves this one.** In 6 seconds the earlier one took it 386 times and this one 18; two against two, 414 and 9. Four of this version alone took it 473 times. Product code does not take the lock without a rest; how often the two versions meet in the installed product is unknown.
- **Taking and letting go of the workforce lock costs more.** On the owner's Mac under load (load average 21 to 29), two runs of 380 alternating pairs each: before, 4.9 and 5.1 ms at p50 and 12.2 and 13.2 ms at p95; after, 8.8 and 8.4 ms at p50 and 23.7 and 22.6 ms at p95. The regression is accepted because the earlier lock was cheaper by leaving out the recovery. It ends in part when the JSON file goes under point 3.
- One small `.sqlite` file stays beside each of the two locks. It holds no data.
- Kernel locks do not reach across hosts or a virtual machine's file share. Lervo runs on one local host.
- The per-record locks of the coordination home (`packages/project-storage/src/coordination-records.ts`) have one name for each record, so a kernel file for each would leave as many files behind. [ADR-1001](1001-lock-a-coordination-record-with-a-link-that-names-its-holder.md) gives them a design of their own.

## Verification

- `packages/agent-workforce/test/workforce-lock.test.ts` covers each row of the table, an interrupted publication, a holder in another process that is asked twice and then killed, and a second caller in one process.
- `packages/sqlite-connection/test/sqlite-connection.test.ts` holds a lock, asks for it again in the same process, and checks from another process that it is still held.
- `apps/cli/test/write-claims.test.ts`, `apps/cli/test/branch-claim.test.ts`, and `apps/cli/test/conversation-reconciliation.test.ts` check that a refusal, a branch notice, and a held `Stop` show the remedy, and that a busy lock still advises a retry.
- A holder was killed 50 times at a random moment. Its file stayed 10 times, and the next call took the lock at once every time.
- 14 faults were planted one at a time, such as the open and close put back, a live process's file taken, and the kernel lock left out. The tests caught 12 at first and all 14 after two cases were added. 16 more were planted for point 5, the remedy, and the two files added to point 1, and the tests caught all 16.
- Not measured: any count in the installed product.
