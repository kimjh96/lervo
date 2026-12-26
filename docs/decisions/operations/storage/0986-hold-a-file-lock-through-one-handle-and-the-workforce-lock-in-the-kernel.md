# ADR-0986: Hold a file lock through one handle, and the workforce lock in the kernel

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0205](../../execution/orchestration/0205-conflict-safe-repository-agent-workforce.md) (what holds the scheduler lock, and how a lock left behind is recovered)
Related: [ADR-0509](0509-install-the-sqlite-busy-handler-before-any-other-statement.md) (the connection every SQLite lock uses)

## Context

Two defects made Lervo's locks untrue in opposite directions.

**A lock nobody held stayed held.** The workforce's `scheduler.lock` and `graph-materialization.lock` were JSON files, created exclusively and removed at the end. After a crash, a file older than 60 seconds was removed only when it named an ended process on this host. Three leftovers were never recovered: an empty file (a crash between the creation and the write), a file whose process number another live process has now, and a file with a host name this host no longer has. Every assignment claim then ended `workforce_busy`, and with it every write that needs a claim, with no holder and no next step named. A review found this by reading the code and by placing such files. No such file was found in three repositories on the owner's Mac on 2026-12-26; how often it happened before is unknown.

**A lock somebody held was let go.** `withSqliteFileLock` created its file with an open and a close on every call, before SQLite opened it. POSIX drops every lock a process has on a file when the process closes any handle on it. A second caller in one process therefore gave the first caller's lock away: before the change, another process was refused while the first caller held the lock and got it once a second caller had asked. Three SQLite stores of repository knowledge did the same, and two more could do it in the moment they first created their file. How many updates were lost this way in the installed product was not measured.

## Decision

1. **A SQLite file is created only when it is missing, and never opened beside SQLite.** `createPrivateSqliteFile` and `createMissingSqliteFile` in `packages/sqlite-connection/src/private-file.ts` own this. The creation is synchronous, so no lock can be taken in the process before its handle closes. An existing file is only looked at. The file lock, the terminal runtime lock, the relation web, the decision comparisons, the node work admission, and the repository source gate use them.
2. **The kernel holds the workforce lock.** `packages/agent-workforce/src/workforce-lock.ts` takes a SQLite lock on `<lock>.sqlite` through `acquireSqliteFileLock`. The kernel lets it go when its holder dies, whatever the file beside it says.
3. **The JSON lock file stays, for earlier versions.** A session or resident that started before an upgrade knows only that file. The holder of the kernel lock publishes it whole, by linking a finished file into place, with `heldBy: "kernel"`. It can go one release after no process of a version without this decision runs on the host any more; until then it costs what the Consequences state.
4. **What a leftover file means follows from who wrote it.** The judge already holds the kernel lock.

   | The lock file                                                                      | Result                                        |
   | ---------------------------------------------------------------------------------- | --------------------------------------------- |
   | says `heldBy: "kernel"`                                                            | A leftover: removed at once, at any age.      |
   | is an earlier version's, up to 60 seconds old                                      | Held: `workforce_busy`.                       |
   | is an earlier version's, older, and names an ended process on this host            | A leftover: removed.                          |
   | is an earlier version's, older, and is empty, names a live process or another host | Not judged: stays, and `workforce_lock_left`. |

5. **`workforce_lock_left` is a failure of its own.** Its message names the holder, the time, the path, and the next step: remove the file when no Lervo process from before the last upgrade is at work. Lervo never takes such a file itself, because a live holder may have it.

## Consequences

- A crash of this version leaves no lock that needs a person, and a live holder's lock is not taken.
- A write a hook refuses for this reason shows the code `workforce_lock_left`. The full message is in the CLI command that takes the lock.
- **Taking and letting go of the workforce lock costs more.** On the owner's Mac under load (load average 21 to 29), two runs of 380 alternating pairs each: before, 4.9 and 5.1 ms at p50 and 12.2 and 13.2 ms at p95; after, 8.8 and 8.4 ms at p50 and 23.7 and 22.6 ms at p95. The regression is accepted because the earlier lock was cheaper by leaving out the recovery. It ends in part when the JSON file goes under point 3.
- One small `.sqlite` file stays beside each of the two locks. It holds no data.
- Kernel locks do not reach across hosts or a virtual machine's file share. Lervo runs on one local host.
- The per-record locks of the coordination home (`packages/project-storage/src/coordination-records.ts`) are still exclusive files without recovery. They have one name for each record, so a kernel file for each would leave as many files behind; they need their own design, which `pli_64e1da9426926723ed6c13f9` holds.

## Verification

- `packages/agent-workforce/test/workforce-lock.test.ts` covers each row of the table, an interrupted publication, a holder in another process that is asked twice and then killed, and a second caller in one process.
- `packages/sqlite-connection/test/sqlite-connection.test.ts` holds a lock, asks for it again in the same process, and checks from another process that it is still held.
- 14 faults were planted one at a time, such as the open and close put back, a live process's file taken, and the kernel lock left out. The tests caught 12 at first and all 14 after two cases were added.
- Not measured: any count in the installed product.
