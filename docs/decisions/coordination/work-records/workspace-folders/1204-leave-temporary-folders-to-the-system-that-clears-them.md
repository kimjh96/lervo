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
- **The system clears these folders already.** macOS deletes files in `/tmp` every day once they were neither read nor written for three days (`/usr/libexec/tmp_cleaner`), and sets three days for `TMPDIR` too (`com.apple.bsd.dirhelper`). Of the 149 PostgreSQL folders, the 35 that were last written four or more days before held 0 MiB. Nothing at the top of `/private/tmp` was older than five days.
- **Finding it is not the obstacle.** A walk three levels deep read 640,764 entries in 15 seconds and found 87% of the allocated size.

## Decision

1. **The bound on resting output does not cover temporary folders.** Lervo clears nothing there: no clone, no copy of a worktree, and no build outside a repository.
2. **A program that leaves much there without a mark clears it itself.** Only it knows that the content can be made again.
3. **This is looked at again** when marked output at rest in temporary folders takes more than the 10 GiB of the bound, counted once, or when Lervo runs on a system that does not clear them.

## Reasons

- **Nothing says who made it.** Every program of the owner's account writes there, and files carry the same owner. The notes of ADR-0913 name only checkouts that share a repository's evidence, and they are kept for a day. A registered worktree has a record of who made it.
- **A copy can hold the only copy.** Agents change files in clones and copies without a commit. The `.git` file of a copied worktree leads to the Git directory of the original, so Git answers there with the index of another folder.
- **The bound counts allocated sizes.** 32.3 GiB of copies would fill it, and output in agents' worktrees would go to free far less than was counted.
- **The gain is small and comes anyway.** At most 8.4 GiB would go once, up to three days sooner.

## Alternatives

- **Clear every tagged directory in `/tmp` that rests.** The mark says that a tool can make it again, not that it was an agent's. This would also clear caches of the owner's own programs.
- **Give each agent a `TMPDIR` of its own.** Then the place says who made it. Most marked output stands in `/private/tmp`, which agents name themselves, so it would be missed. Shared caches in `TMPDIR`, 4.0 GiB for Node's compile cache alone, would be made once for each agent.
- **List the folder names of projects.** ADR-0926 gives the reasons against lists.

## Consequences

- Up to about three days of temporary output stay on the disk. A program that reads its files again keeps them longer.
- The PostgreSQL folders are the largest part that is not shared. The project that makes them has a sweep with a cap of 1 GiB, and it runs on its server only, not on this Mac.

## Verification

`apps/cli/test/resting-output-host.test.ts`, "touches nothing outside registered worktrees, also in a copy that names one as its own": a pass that clears everything at rest leaves a clone, a copy of a worktree with its uncommitted file, and a marked build outside a repository as they were.
