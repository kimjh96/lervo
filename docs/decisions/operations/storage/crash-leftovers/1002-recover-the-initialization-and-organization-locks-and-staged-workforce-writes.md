# ADR-1002: Recover the initialization and organization locks and staged workforce writes

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0222](../../../execution/orchestration/0222-isolated-agent-workspace-lifecycle.md) (when an initialization lock is recovered, and what a damaged one ends with), [ADR-0986](../0986-hold-a-file-lock-through-one-handle-and-the-workforce-lock-in-the-kernel.md) (where the lock's code is, and how a leftover of this version is known)
Related: [ADR-1001](../1001-lock-a-coordination-record-with-a-link-that-names-its-holder.md) (the locks of single records)

## Context

Three more things a crash leaves in the coordination home stayed for good.

- **`.initializing.lock`**, which one process holds while it prepares the home. An empty file, a damaged one, and one whose process number another process has now blocked every later preparation. Lervo removed other leftovers by name, so it could remove a lock taken in between.
- **`agent-organization.lock`**, taken for each change of the agent organization. It had the same faults. Two copies of its module existed, and nothing used the one in `apps/node-runtime`. Its failures had no code.
- **Staged files under `workforce/`**, named `.<file>.<process>.<random>.tmp`. A crash before the rename left them, and nothing removed them. On 2026-12-26 one of three repositories on the owner's Mac had 3 of them.

How often a crash left one of the two locks in the installed product is unknown.

## Decision

1. **Both locks are taken as the workforce lock is.** `packages/project-storage/src/published-file-lock.ts` holds the kernel lock on `<lock>.sqlite` and publishes the whole lock file for earlier versions. `transition-file-lock.ts` adds how the workforce and organization locks read an earlier version's file, and `coordination-initialization-lock.ts` how the initialization lock does.
2. **The holder keeps a second name of its lock file, `<lock>.next`.** A lock file that is the same file as its second name was published by a holder of the kernel lock. Whoever has that lock now knows it for a leftover, without judging a process. An earlier version refuses an initialization lock with an unknown field, so the file itself cannot say this.
3. **A file that a crash left aside goes back and is judged again.** ADR-0986 moves a judged file to `<lock>.aside` before removing it. A crash at that moment could hide an earlier version's live lock.
4. **What an earlier version's initialization lock means:**

   | The lock file                                                               | Result                                               |
   | --------------------------------------------------------------------------- | ---------------------------------------------------- |
   | Names a process that has ended                                              | A leftover: removed at once                          |
   | Names a running process, or none, and is less than 15 seconds old           | Waited for, up to 15 seconds; then as below, or busy |
   | Names a running process, or none, and is older or dated later than now      | Stays; `coordination_lock_left`                      |
   | Is open to other users, not readable, not a plain file, or over 4,096 bytes | Stays; `coordination_home_invalid`, with the path    |

   The organization lock follows the table of ADR-0986, with `coordination_busy` and `coordination_lock_left`. The message of a lock that is left names the holder, the time, the path, and the next step. The error carries that text as its `remedy`, as ADR-0986 has it, so a write hook's refusal shows it instead of advising a retry. The locks of ADR-1001 do the same.

5. **One module owns the organization lock**, `packages/project-storage/src/agent-organization-mutation.ts`.
6. **`lervo upgrade` removes abandoned staged files** in the workforce home and in each of its folders, once for each repository. A staged file is abandoned when its process has ended: the rename that would have made it real can no longer happen. The receipt lists `abandoned_workforce_writes` as applied when a file went, and as skipped with a code when the sweep failed. A failed sweep does not fail the upgrade.

## Alternatives

- **Sweep beside each write.** Every write would then read a folder that grows with the number of assignments.
- **One staged name for each file**, as ADR-1001 has for records. It needs one lock that covers every writer of the file, and it would leave the files that exist now.
- **Take an old initialization lock whose process number is in use when that process started later than the file.** Lervo could judge this through `ps`, as ADR-1001 does. The case ends when no earlier version runs, so it is reported instead.

## Consequences

- A crash of this version leaves no lock that needs a person. Among processes of this version, a live holder's lock is not taken.
- **Beside an earlier version that still runs, the gaps of ADR-0986 stay.** An earlier version removes a leftover by name and can remove this version's live file.
- A staged file whose process number is in use stays until a later upgrade.
- A damaged initialization lock ends `coordination_lock_left`; it ended `coordination_home_invalid` before.
- One small `.sqlite` file stays beside each lock. It holds no data.
- **Taking and letting go of either lock costs more in the built package.** On the owner's Mac (load average 14 to 16), two runs of 400 alternating pairs for each lock: before, 3.9 ms at p50 and 4.3 to 4.6 ms at p95; after, 4.3 to 4.5 ms at p50 and 5.0 to 5.7 ms at p95. The regression is accepted because the earlier locks were cheaper by leaving out the recovery. It ends in part when the lock files for earlier versions go, under point 3 of ADR-0986.

## Verification

- `packages/project-storage/test/coordination-initialization-lock.test.ts` covers each row of the table, each case of its last row (another user's access, no read access, a link, a folder, a pipe, a socket, and the size), both names a crash can leave, a file that changes hands before its removal, and eight callers at once. `agent-organization-mutation.test.ts` covers the organization lock, and the cases of `packages/agent-workforce/test/workforce-lock.test.ts` cover the shared lock, with a holder that is killed.
- `packages/filesystem-durability/test/staged-file.test.ts` and `apps/cli/test/upgrade-abandoned-writes.test.ts` cover the sweep and its receipt.
- 30 faults were planted one at a time, such as a live process's lock taken, the second name ignored, and a failed sweep kept silent. The tests caught 29 at first and all 30 after one case was added: an earlier version's empty file that is newer than the clock by a fraction of a millisecond. Five more were planted later, one for each guard behind the last row of the table, and each failed a test.
- Not measured: any count or time in the installed product.
