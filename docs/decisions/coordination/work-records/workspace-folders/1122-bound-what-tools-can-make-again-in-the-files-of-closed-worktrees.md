# ADR-1122: Bound what tools can make again in the files of closed worktrees

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0888](0888-bound-what-tools-can-make-again-in-resting-places.md) (decisions 1 and 3), [ADR-0926](0926-know-output-its-tool-could-not-mark.md) (decision 5), [ADR-0868](../0868-carry-out-what-git-ignores-instead-of-sorting-it.md) (decision 1: covered output that was carried whole may go before the 30 days), [ADR-0964](0964-close-the-worktrees-agents-made-inside-their-places.md) (decision 5: carried output that tools can make again may go before its 30 days, when the bound needs the room)
Amended by: [ADR-1153](1153-judge-output-by-the-use-of-each-directory.md) (decision 1: built output of a worktree in use goes after all output at rest)
Related: [closing](../../../../specifications/knowledge/work-records/closing.md)

## Context

A close carries what Git ignores and no tool marked out of the worktree, and keeps it for 30 days (ADR-0868). When that was decided, what was carried was a few megabytes of each worktree. Nothing bounded it.

On the owner's Mac on 2026-12-30 the carried files stood in 379 directories. 124 of them held a `target` that Cargo had not tagged, 53.7 GiB by `du`, while 18 GiB of the disk were free. The pass over resting places could not see any of it: it looks only at worktrees that stand. Its last 16 passes found at most 2.7 GiB.

The repositories' memory of tagged output (ADR-0926) already covers most of it. Read only, it covers 1,535 of the carried directories, 120 of the 124 `target` directories among them. The other 4 hold an entry no tag covered, so they may hold an only copy.

## Decision

1. **The files a close carried out of a worktree are a place of the bound on resting output.** Each directory a close carried to is one place, at rest since the close. It shares the one bound of 10 GiB with the worktrees that stand, and what rested longest goes first.
2. **There, only what the repository's memory of tagged output covers can go.** The close carried the directory whole, every entry right inside it stood in the tagged directories of two worktrees at the same path, and no other repository is inside. A directory was not carried whole when the worktree's commit holds a file under it: then the close carried single files, and each may be the only copy. A path that passes a link is left alone, because it can lead out of the carried files. Everything else stays for its 30 days, however large, because it may be the only copy.
3. **Only a worktree that closed counts.** While the one the record names still stands, because its close goes on or died, its files are left alone. So are the files the report names under `leftFiles`.
4. **The close itself does not change.** It still carries everything without a mark of its own and deletes nothing.
5. **A cleared directory first moves to `closed-worktrees/cleared-output/` in one step,** so a pass that is stopped never leaves half of one. The next pass deletes what is left there first, and counts it under `failed` when it stays.
6. **A report that cannot be read counts as one `unread`,** and nothing of closed worktrees is cleared then.

`apps/cli/src/closed-worktree-places.ts` owns which places these are and what of them can go.

## Alternatives

- **A list of output names.** It grows with each tool, and a name does not say who made a directory.
- **Delete covered output at the close.** What stands there now would stay for its 30 days, and a conversation brought back an hour later would build again for no reason.
- **Fewer than 30 days for everything.** An only copy would go sooner to make room for what can be made again.

## Consequences

- What has piled up goes with the first passes after the install, by the same rule, without a command. One pass runs for at most 30 minutes and the next starts within about an hour.
- A worktree brought back after a pass may lack its build output, and the next build there runs in full.
- Closed worktrees and standing ones share 10 GiB, so output in a standing worktree that rested longer than a recent close goes before it.
- The disk that comes free is less than `du` says where files share blocks.
- A repository without the memory, or a tool that never tags, keeps its carried output for 30 days without a bound.
- Unmarked files in worktrees that stand, in use or not, are outside this decision.
