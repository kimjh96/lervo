# ADR-0703: Let nothing of Lervo's keep a finished worktree, and end an agent's programs with its session

Status: `accepted`
Decision date: 2026-12-03
Amended by: [ADR-0868](0868-carry-out-what-git-ignores-instead-of-sorting-it.md) (decision 1, and the untagged `dist/`), [ADR-0911](left-programs/0911-end-what-a-command-leaves-when-it-ends.md) (decision 5, what a finished command leaves), [ADR-0964](workspace-folders/0964-close-the-worktrees-agents-made-inside-their-places.md) (decision 3: each close has refs, a record, and a lock of its own)
Amends: [ADR-0700](0700-call-agents-only-when-work-changes.md) ([closing](../../../specifications/knowledge/work-records/closing.md))
Related: [ADR-0695](../conversations/agent-organization/0695-close-finished-conversations-from-the-core.md), [turns the core starts](../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md)

## Context

The owner asked on 2026-11-29, 11-30, 12-01, and 12-02 that finished conversations clean up after themselves. On 2026-12-01 there were 99 worktrees under `~/.lervo/workspaces/lervo`, 171 GB in total.

We measured on the owner's Mac on 2026-12-03, reading only. The trigger works: all 14 sub-conversations whose records say they are finished are closed. The 7 closed that day left all 15 of their worktrees, for `ignored_files`. The check of ADR-0700 would leave every one of the 53 worktrees present:

| Reason                                    | Worktrees |
| ----------------------------------------- | --------: |
| `ignored_files`                           |        38 |
| `reflog_only_commits`                     |        12 |
| `uncommitted_changes` (conversation open) |         3 |

What the 38 `ignored_files` worktrees held:

- All 38: `.lervo/state/` and `.lervo/data/`.
- 37: `.claude/settings.local.json`, which held only Lervo's claim handler in all 67 copies on the host.
- 22: a pnpm workspace package's `node_modules`, counted as unmarked because pnpm marks only the root's.
- 26: the build's `dist/`.
- 1: `apps/ade/src-tauri/gen/`.

Nothing but Lervo's own files and pnpm package directories kept 11 of them.

When the sizes were measured later that day, 54 worktrees took 62.2 GiB, and the 14 then left for `reflog_only_commits` held 40.9 GiB of it. A rebase or a reset leaves commits that only the worktree's reflog reaches, and Git itself drops those after 30 days (`gc.reflogExpireUnreachable`).

The same day, 43 processes ran with their working directory in a conversation worktree. A test fixture, `lervo-orphan-exit`, had run for 36 hours with launchd as its parent. The session host ends what a provider started only when the owner presses Stop. Idle rest, `session.stop`, a mode switch, and the session host's own exit signal the provider alone, and nothing lists what is left.

## Decision

1. **Lervo's own files leave first.** `.lervo/state/`, `.lervo/data/`, and `.claude/settings.local.json` when it holds only the claim handler never keep a worktree. Right before the worktree goes, after its record is written, they move beside the report, and the record's restore command copies them back. When the worktree stays after all, they go back. Local settings with anything of the user's still keep it.
2. **pnpm's package directories are marked.** A package's `node_modules` counts as marked when the root's `node_modules` carries pnpm's mark and pnpm's lockfile there names the package as an importer.
3. **The close keeps what only the reflog reaches.** A commit that no branch and no remote holds, and that the worktree's reflog reaches, is kept under a ref beside the close's own, `refs/lervo/closed/<workspace>/<worktree>-reflog-<n>`, for the same 30 days. The worktree then goes. Past 64 such commits it is still left, for `reflog_only_commits`.
4. **This repository marks its build output.** Each package's `build` ends by tagging its ignored `dist/` with `CACHEDIR.TAG`, so a build that empties `dist/` first, as Vite does, still leaves it marked. A name still says nothing; the tag does. Worktrees built before this keep their untagged `dist/` and stay listed.
5. **An agent's programs end with its session.** Every ending of a session, not only Stop, ends the provider together with what it started, by the rules Stop uses today: recognized by process number and start time, never Lervo's background programs, never a process that cannot be traced to the provider. What still runs, or could not be traced, is listed with its session, and never ended. A turn's end ends nothing, because a provider may keep background work across turns.
6. **Tests end what they start.** A test that starts a process ends it in `finally`, and a fixture process ends by itself within a bound.

## Consequences

### Worktrees on 2026-12-03

Of the 54 worktrees, with decisions 1 to 3:

- 10 would go at their close.
- 2 hold uncommitted changes.
- 42 (59.9 GiB) are still kept by ignored files. In 37 of them, only a `dist/` that a build made before decision 4 is left.

A worktree whose conversation builds after decision 4 ships goes.

### Closing again

- A worktree left when its conversation closed, before this release or after, is tried again each time the resident core starts. When every worktree the conversation left would go now, the same close runs again, by the same rules.
- Of the 18 left on 2026-12-04, 2 would go that way. The other 16 held a `dist/` built before decision 4.
- A close again therefore also carries out any untagged `dist/` of a package, whenever and however it was built (beside a tracked `package.json`, with no other repository in it), when the default branch or its upstream holds the worktree's commit, so the build makes it again from there. Like Lervo's files, it is kept beside the report for 30 days and comes back with the restore command.
- With that, 17 of the 18 go, carrying 930 MiB aside; the last also holds `apps/ade/src-tauri/gen/` and stays listed.
- A first close never carries an untagged `dist/`.

### Session programs

Decision 5 shipped in the session host with [#1025](https://github.com/kimjh96/lervo/pull/1025). Terminal (PTY) sessions are not covered.

### Branch bindings and Lervo's own branches

On 2026-12-04, `lervo workspace start` failed because the workstream branch bindings ([ADR-0682](../../execution/orchestration/governed-work/workstream-concurrency/0682-keep-a-conversations-workstream-across-its-branches.md)) were full: all 256 named branches that still existed, and 452 of the 598 local branches were merged into `origin/main`. 149 of the bindings named merged branches no worktree had checked out.

- Past the bound, those bindings now go too.
- When the resident core starts, it also deletes Lervo's own branches (the `lervo/<name>-<6 hex>` branch a launch record names) of conversations that closed or were removed, once the default branch or its upstream holds them and no worktree has them checked out.
- Before each goes, a ref under `refs/lervo/pruned/` keeps its commit, which a branch the default branch holds only as patch copies needs, and the cleanup report records it with the command that brings it back, for 30 days.
- Whether a worktree has it checked out is looked at once more right before it goes.
- The owner's `conversations_cleaned` item counts the branches deleted.
- On that day this deleted 1 branch, because the rest were made by agents by hand or belonged to conversations the launch records no longer name.
- No other branch is ever deleted.
