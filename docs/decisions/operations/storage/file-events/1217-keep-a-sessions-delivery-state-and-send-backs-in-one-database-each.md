# ADR-1217: Keep a session's delivery state and send-backs in one database each

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0854](../../../knowledge/store/turn-judgment/0854-send-every-confirmed-owner-rule-break-back-at-the-next-tool-call.md) (where the send-back records are, and what a writer waits for), [ADR-0941](../../../knowledge/store/delivery-evidence/0941-keep-what-each-subagent-received-apart-from-its-session.md) (a subagent's state is a row beside its session's, not a file), [ADR-1167](../../../knowledge/store/delivery-evidence/1167-keep-a-contexts-delivery-marks-until-it-is-emptied.md) (no mark is lost between a hook's second read and its write)
Related: [ADR-1207](1207-write-a-file-only-when-something-changed-and-keep-a-busy-one-open.md) (the goal and the first step), [ADR-1212](1212-keep-a-served-hooks-knowledge-stores-open.md) (the second step and how a hook finds what its process keeps), `pli_ac1062630fa26f36fe509c02`

## Context

Two records change with almost every tool call: what a context was given, and what is sent back to it. Each was a file of its own per session, replaced whole for every change. macOS reports a written file to its file event service when the file is closed, and again when it takes the other's place, so one change was about two rounds of that service.

Writing the file another way does not help much. Twenty replacements of a 20 KB file took 28 and 33 rounds as written, 31 and 23 in one synchronous step, and 24 and 26 without the other folder. What costs is the close.

## Decision

1. **The states of a project's contexts are rows of one SQLite database, and its send-back records are rows of another** (`packages/repository-knowledge-runtime/src/session-record-database.ts`): `.lervo/state/terminal-integration/knowledge-delivery/states-v1.sqlite` and `.lervo/state/knowledge/send-backs-v1.sqlite`. A process that serves hooks keeps both open from one hook to the next, as it keeps the knowledge stores (ADR-1212), and a commit to an open log closes nothing. A hook in a process of its own opens and closes them.
2. **They are two databases because damage means different things.** Delivery state that is lost makes rules come again, so an unusable database is moved aside to `states-v1.sqlite.unusable` and an empty one takes its place. A send-back that is lost is never told, so an unusable database stays where it is, and every use says so. The attention report names that file and how to put it right (`apps/cli/src/turn-judgment-attention.ts`).
3. **A change is one transaction.** It reads what the row holds by then, changes that, and writes it. Another writer is waited for, and past the wait nothing was written. The draft files are gone, and the lock file of the send-backs is taken only while a file of an earlier release is there (decision 5). A commit survives a killed process; a power loss may take the last ones, as before.
4. **A database that cannot be read fails the delivery** as a knowledge store that cannot open does, and the hook says so. Before, a state file that could not be read counted as an empty state and nothing was said. A row that does not parse still counts as a context that received nothing.
5. **Each session's file is taken in at its first change** and removed after the commit that holds it. Nothing converts all files at once, so an unreadable send-back file stays and keeps being counted as unreadable. A file that stands beside a row was written by a process of an earlier release that still ran, or was left by one that ended before it removed it. Its send-backs are added to the row's (`packages/repository-knowledge-runtime/src/owner-rule-send-back-store.ts`). The read of the file, the commit, and the removal happen under the lock that release writes the file with, so what it adds meanwhile is not removed unread. A session without such a file opens no lock. For delivery state the lists are joined and the delivered set is emptied, because neither side alone tells what the context still holds: the rules come again. Files that no session came back for go after 30 days (`packages/repository-knowledge-runtime/src/session-record-files.ts`).
6. **The bounds stay:** 256 sessions of send-backs; 256 states of sessions and 256 of subagents, cut to 192 when passed. The one just written stays, even when a clock set back makes it the oldest. A state that did not change is not written again within an hour.

## Alternatives

- **One database for both.** One damaged file would then either lose send-backs or keep every hook from delivering.
- **Keep a file open for each session and write in place.** A reader could see half a record, and a killed writer could leave one.
- **The knowledge store.** Its events are kept for good. These records change many times a minute, and only their last state matters.
- **Write less often.** The state a hook leaves unwritten is where the next look for written files begins, and a claim that is not written lets two hooks judge the same words. Either loses a rule or pays for a judgment twice.

## Consequences

One script changed a real record 20 times through the functions the hooks call, 0.2 seconds apart, before and after this change. It was run twice each way, side by side, at a load of 34 to 38.

|                           | Before       | Kept open  | Opened each time beside a keeper | Opened each time, nobody keeps it |
| ------------------------- | ------------ | ---------- | -------------------------------- | --------------------------------- |
| Delivery state, rounds    | 44, 41       | 2, 1       | 21, 21                           | 69, 56                            |
| Send-backs, rounds        | 30, 28       | 2, 1       | 21, 21                           | 51, 53                            |
| Delivery state, median ms | 15.13, 11.87 | 4.21, 2.58 | 4.99, 2.58                       | 8.37, 6.11                        |
| Send-backs, median ms     | 7.79, 4.74   | 4.04, 1.37 | 4.40, 2.11                       | 5.80, 4.02                        |

- **A hook that nobody serves costs more rounds than before**, while no process keeps the database open: the last connection to close folds the log into the database and removes it. In the samples of 480 seconds, two serving processes wrote nearly all the delivery states.
- **The goal is not reached by this step.** With these writes taken out of the samples, Lervo's share falls from 4.75 to 3.85 rounds a second, or from 4.30 to 3.39 by the other way of counting. The goal is 3.2. The log of judgment calls is next: without it the estimates are 3.66 and 3.19.
- **During an upgrade** a process of the earlier release writes files that a newer one joins. In that time rules can come again, and a stretch of words can be judged twice. A written path that the earlier release records between the read and the removal of a state file can be lost, because that release writes those files under no lock: 21 of 1,747 in a run of an earlier and a newer process on one session, against 395 of 1,425 between two earlier ones.
- **After a downgrade** the earlier release sees no files. Its contexts get their rules again, and send-backs that only the database holds are not told until the newer release runs again.
- **A damaged send-back database stops the send-backs of every session of the project,** where a damaged file stopped those of one. One that is cut to 0 bytes is a new database to SQLite: it starts again and nothing says so.
- A serving process holds up to eight of these databases open, and closes the one unused the longest past that.
- **Unknown:** the rounds of an installed day, which `pli_c5218330` counts.

## Verification

- `packages/repository-knowledge-runtime/test/session-record-database.test.ts`: a use writes all or nothing; another writer is waited for, then given up with nothing written; the bound never takes the row just written; a damaged database gives way or stays, as its owner says; a kept one is opened once, and anew when its file was removed or replaced; the ninth closes the one unused the longest; four processes that make the database at once and add to one row lose no change.
- `packages/repository-knowledge-runtime/test/owner-rule-send-back-store.test.ts`: an unreadable row, file, or database is never written over, and says so; a file is taken in before and beside its row, and what an earlier release adds while that happens stays; its lock is opened only then; old files go after 30 days; the bound.
- `apps/cli/test/owner-rule-send-back-attention.test.ts`: a damaged send-back database is named with its next step, and a failure of another kind asks nobody to move it aside.
- `apps/cli/test/terminal-knowledge-session-write.test.ts`: an unchanged state is written again only after an hour; a damaged database starts again; one that cannot be opened says so; a file is taken over with its marks; a file beside a row brings the rules again and keeps the rest; the bounds of each kind.
- `apps/cli/test/delivery-marks-of-calls-at-once.test.ts` and `apps/cli/test/terminal-kept-session.test.ts`: what hooks running at once mark stands side by side.
