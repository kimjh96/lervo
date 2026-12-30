# ADR-0868: Carry out what Git ignores in a finished worktree instead of sorting it

Status: `accepted`
Decision date: 2026-12-22
Amended by: [ADR-1122](workspace-folders/1122-bound-what-tools-can-make-again-in-the-files-of-closed-worktrees.md) (carried build output shares the bound on resting output, and may go before the 30 days)
Related: [ADR-0867](0867-look-at-a-worktree-its-owner-removes-as-at-a-finished-one.md) (the owner's own removal follows the same look)
Amends: [ADR-0703](0703-let-nothing-of-lervos-keep-a-finished-worktree.md) (decision 1, and the untagged `dist/` of a close again) ([closing](../../../specifications/knowledge/work-records/closing.md))

## Context

A finished conversation's worktree goes only when nothing in it can be lost. For what Git ignores, the close tried to tell files that can be made again from files that may be the only copy. One ignored path without a tool's mark kept the whole worktree.

A read-only measurement on the owner's Mac on 2026-12-22 found 6 worktrees of closed conversations left for `ignored_files`, each with no uncommitted change. 5 of them held a `node_modules` of 623 to 627 MB. What kept them was small:

| What no tool had marked                                                         | Worktrees |
| ------------------------------------------------------------------------------- | --------: |
| Directories of packages since removed, holding only `dist/` and `node_modules/` |         2 |
| `apps/ade/src-tauri/gen/` (344 KB) and an untagged `dist/`                      |         2 |
| A `node_modules/` holding only a test cache (316 KB)                            |         1 |
| A package directory with only `node_modules/`, and an untagged `dist/`          |         1 |

ADR-0703 had already made two exceptions, for Lervo's own files and for an untagged `dist/`. Each new tool or removed package would need another. Only the maker of a file can say whether it is the only copy, so a longer list never ends the problem.

## Decision

1. **What no tool marked is carried out, whatever it is.** Right before the worktree goes, everything Git ignores in it without a tool's mark moves to a directory of this close alone, `closed-worktrees/<workspace>/<worktree>-<close>/` beside the report, at the same paths. The restore command copies it back. It is kept for 30 days, like the commits only the reflog reaches.
2. **What a tool marked goes with the worktree.** The marks stay those of ADR-0703: `CACHEDIR.TAG`, or an installer's mark in a package's `node_modules`.
3. **Another repository inside still keeps the worktree.** An ignored directory that holds one is left (`ignored_files`), because a move breaks the links of its worktrees. A directory that cannot be looked into is left as `not_checked`.
4. **A close deletes and writes over no file but what a record past its 30 days names.**
   - When the worktree stays, what the close carried goes back, except where the worktree has the file again.
   - What does not go back, and what an earlier close that died left, stays in its own directory and is named under `leftFiles` in the report.
   - A record past its 30 days deletes no carried file while its worktree still stands; the files move to `leftFiles`.
   - The worktree's next close takes them over (`earlierFiles`), and its restore command copies the older directories first.
5. **The exceptions go.** The close no longer recognizes Lervo's own files or an untagged `dist/`, and a first close and a close again follow the same rules.

## Consequences

- No file is lost at the close. After 30 days a carried file is deleted with its record once the worktree is gone, even if it was the only copy. Until then the cleanup report names where it is and the command that brings it back.
- A close that died before the worktree went can leave files out of it while it stays. They are not put back by themselves; the report names where they are, without a limit in time until the worktree closes.
- An environment file such as `.env` is carried too. It stays on this host, under the Lervo home, with the permissions it had.
- Carried files take disk for 30 days. In the 6 worktrees above, the large directories are marked and go; what is carried is mostly build output of a few megabytes.
- The report's field keeps its name, `lervoFiles`, so records written before this still read.
- A worktree whose conversation has no launch record any more is not found by a close again, so this change does not remove it. One of the 6 is such a worktree. pli_fe24bed9 covers it.
