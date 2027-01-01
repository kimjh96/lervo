# ADR-1204: Leave temporary folders to the system that clears them

Status: `accepted`
Decision date: 2027-01-01
Related: [ADR-0888](0888-bound-what-tools-can-make-again-in-resting-places.md) (which places the bound covers), [ADR-1153](1153-judge-output-by-the-use-of-each-directory.md), [ADR-0913](../../../execution/grounding/0913-note-the-checkouts-a-turn-reaches-as-its-calls-run.md) (the checkouts a turn reaches), [closing](../../../../specifications/knowledge/work-records/closing.md)

## Context

Agents also work outside their worktrees. In `/tmp` and in `TMPDIR` they clone repositories, copy whole worktrees, and build. The bound of ADR-0888 covers only worktrees that Lervo made and worktrees registered inside them, so none of this is under it. On 2026-12-31 these folders took most of the disk that was newly written, by the sizes `du` gives.

## Measured

The owner's Mac was read on 2027-01-01 between 05:35Z and 06:05Z, and nothing was written. "Allocated" is what `du` and the bound count. "Once" counts each disk block one time over the whole set, because APFS copies share their blocks. What files outside the set share is not taken off, so "once" is the most that clearing could free.

| In `/tmp` and `TMPDIR`                                  | Places | Allocated | Once     |
| ------------------------------------------------------- | ------ | --------- | -------- |
| Everything a tool marked as its own                     | 849    | 39.8 GiB  | 14.7 GiB |
| Of it, in no repository                                 | 291    | 15.6 GiB  | 12.1 GiB |
| Of it, nothing inside changed for 6 hours               | 618    | 32.3 GiB  | 8.4 GiB  |
| PostgreSQL folders of one project's tests, with no mark | 149    | 15.7 GiB  | 14.5 GiB |

- **Most of it is copies.** In the largest folder, 15.2 GiB of marked output took 0.7 GiB of blocks.
- **The system clears these folders already.** In `/tmp`, macOS deletes at every midnight each file whose last read, last write, and last change of name or rights all lie four full days back or more (`/usr/libexec/tmp_cleaner` asks `find` for `+3` days, which begins at the fourth), so a file stays four to five days. For `TMPDIR` it sets three days and looks every day at 03:35 (`com.apple.bsd.dirhelper`), so a file stays three to four. A move or a change of rights starts the count again.
- **The ages of the files show it.** A second count on the same day, at most 3,000 files from each folder, used the latest of the three times. Of 447,949 files in `/private/tmp`, 8,504 were 4.5 to 4.75 days old and one was older. Of 378,284 in `TMPDIR`, 48 were older than 3.75 days. The Mac had been running for 5.25 days by then, so a restart does not explain either end. Of the 149 PostgreSQL folders, all in `TMPDIR`, the 35 that were last written four or more days before held 0 MiB.
- **Finding it is not the obstacle.** A walk three levels deep read 640,764 entries in 15 seconds and found 87% of the allocated size.

## Decision

1. **The bound on resting output does not cover temporary folders.** Lervo clears nothing there: no clone, no copy of a worktree, and no build outside a repository.
2. **A program that leaves much there without a mark clears it itself.** Only it knows that the content can be made again.
3. **Lervo does not measure these folders, so it reports no size of theirs.** This is looked at again when a search for what fills the disk finds marked output there as a main part, or when Lervo runs on a system that does not clear them. No size is set as the trigger, because nothing would notice that it was passed.

## Reasons

- **Nothing says who made it.** Every program of the owner's account writes there, and files carry the same owner. The notes of ADR-0913 name only checkouts that share a repository's evidence, and they are kept for a day. A registered worktree has a record of who made it.
- **A copy can hold the only copy.** Agents change files in clones and copies without a commit. The `.git` file of a copied worktree leads to the Git directory of the original, so Git answers there with the index of another folder.
- **The bound counts allocated sizes.** 32.3 GiB of copies would fill it, and output in agents' worktrees would go to free far less than was counted.
- **The gain is small and comes anyway.** At most 8.4 GiB would go once, up to five days sooner.

## Alternatives

- **Clear every tagged directory in `/tmp` that rests.** The mark says that a tool can make it again, not that it was an agent's. This would also clear caches of the owner's own programs.
- **Give each agent a `TMPDIR` of its own.** Then the place says who made it. Most marked output stands in `/private/tmp`, which agents name themselves, so it would be missed. Shared caches in `TMPDIR`, 4.0 GiB for Node's compile cache alone, would be made once for each agent.
- **List the folder names of projects.** ADR-0926 gives the reasons against lists.

## Consequences

- Four to five days of temporary output stay in `/tmp`, where most marked places stand (778 of 849), and three to four days in `TMPDIR`. A program that reads its files again keeps them longer.
- Temporary output can grow without a word from Lervo. Whoever looks into a full disk has to count these folders too.
- The PostgreSQL folders are the largest part that is not shared. The project that makes them has a sweep with a cap of 1 GiB, and it runs on its server only, not on this Mac.

## Verification

`apps/cli/test/resting-output-host.test.ts`, "touches nothing outside registered worktrees, also in a copy that names one as its own": a pass that clears everything at rest leaves a clone, a copy of a worktree with its uncommitted file, and a marked build outside a repository as they were.
