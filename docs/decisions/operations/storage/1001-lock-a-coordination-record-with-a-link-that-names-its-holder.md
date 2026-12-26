# ADR-1001: Lock a coordination record with a link that names its holder

Status: `accepted`
Decision date: 2026-12-26
Related: [ADR-0986](0986-hold-a-file-lock-through-one-handle-and-the-workforce-lock-in-the-kernel.md) (the workforce lock, and why a file is judged again before it goes), [ADR-0222](../../execution/orchestration/0222-isolated-agent-workspace-lifecycle.md) (the coordination home these records live in)

## Context

Each change of a coordination record, such as a workspace, an integration attempt, or the integration queue, takes `locks/<collection>-<record>.lock` in the coordination home. The lock was a file created exclusively, then filled with its holder, then synced. Nothing ever took one over. A process that ended between the creation and the removal left the file, and every later change of that record ended `coordination_busy`, without the holder, the path, or a next step.

A review found this by reading the code. On 2026-12-26 the `locks/` folder was empty in three repositories on the owner's Mac; how often a leftover happened before is unknown.

The same crash also left the content it was staging as `.<record>.json.<process>.<random>.tmp`, which nothing removed.

## Decision

1. **The lock is a symbolic link whose target is the holder's description**: the process number, when that process started, and when it took the lock. A link appears whole or not at all, so this version leaves no lock without a holder. The link points at no file. An earlier version creates its file exclusively at the same path and still finds it taken.
2. **What a lock means follows from its holder.**

   | The lock                                                                                 | Result                               |
   | ---------------------------------------------------------------------------------------- | ------------------------------------ |
   | Its process has ended                                                                    | Taken over, at any age               |
   | Its process number is in use and the lock is at most 60 seconds old                      | `coordination_busy`, with the holder |
   | Older, and the process with that number started more than 2 seconds after the holder did | Taken over: it is another process    |
   | Older, and the process with that number is the holder                                    | `coordination_busy`, with the holder |
   | Older, and nothing says which of the two it is                                           | `coordination_lock_left`             |

   The last row holds for an earlier version's file that is empty or whose process number is in use, and for a host where `ps` does not answer. An empty file at most 60 seconds old reads as held, because an earlier version may still be writing it. `ps` is asked for the start in UTC, so a change of the host's time zone does not make a holder look like another process. A lock that goes while it is read counts as let go.

3. **`coordination_lock_left` is a failure of its own.** Its message names the holder, the time, the path, and the next step. Lervo does not take such a lock itself, because a live holder may have it.
4. **A leftover is judged again under one kernel lock before it goes.** `locks/record-lock-recovery.sqlite` is one file for the repository, created by the first recovery. Two processes that find one leftover therefore cannot remove each other's new lock.
5. **Staged content has one name for each record.** Only the holder of the record's lock uses it, and the next change of the record removes what a crash left there.

`packages/project-storage/src/coordination-record-lock.ts` owns points 1 to 4, and `coordination-records.ts` owns point 5.

## Alternatives

- **A kernel lock for each record**, as the workforce lock has. It leaves one file for each record for good.
- **One kernel lock for all records.** Changes of unrelated records would wait for each other, and each would pay for a SQLite connection.

## Consequences

- A crash of this version leaves no lock that needs a person, unless `ps` does not answer.
- **A change of a record took less time in the built package**, because a link needs no sync. On the owner's Mac under load (load average 21 to 26), four runs of 400 alternating pairs, two with no other record and two with 5,000 in the folder: before, 9.3 to 10.1 ms at p50 and 16.4 to 26.2 ms at p95; after, 5.2 to 5.7 ms and 10.3 to 20.5 ms. The number of records made no difference at p50. The installed product was not measured.
- An earlier version still running takes nothing over. It reads this version's leftover as busy until this version recovers it.
- **Unknown:** whether a large step of the clock on Linux also moves the start that `ps` gives for a running process. If it moves more than 2 seconds forward, a live holder's lock older than 60 seconds would be taken.
- A holder that is stopped, not ended, keeps its lock. The message names its process number.
- A transition that ends between its event and its record leaves the event. The next transition of the record writes an event of its own, so the first one stays as an event of a change that did not happen.
- Files staged by an earlier version keep their random names and are not removed.
- `.initializing.lock`, `agent-organization.lock`, and the staged files under `workforce/` had defects of the same kind. [ADR-1002](crash-leftovers/1002-recover-the-initialization-and-organization-locks-and-staged-workforce-writes.md) recovers them.

## Verification

- `packages/project-storage/test/coordination-record-lock.test.ts` covers each row of the table, a holder that takes the lock between the two judgments, twelve callers that find one leftover at once, a recovery that does not end, and a crash before each kind of change of a record.
- 16 faults were planted one at a time, such as a live holder's lock taken, the second judgment left out, and the staged files kept. The tests caught 14 at first and all 16 after two cases were added.
- A review then found three faults in how a lock is read: the time zone, a new empty file reported as left, and a raw `EINVAL` when a holder let go. The test covers each one.
- Not measured: any count or time in the installed product.
