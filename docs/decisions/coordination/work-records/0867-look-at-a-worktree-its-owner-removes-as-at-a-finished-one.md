# ADR-0867: Look at a worktree its owner removes as at a finished one

Status: `accepted`
Decision date: 2026-12-22
Amends: [Lervo ADE sessions](../../../specifications/execution/product-surfaces/ade-sessions.md) ("Retiring a workspace")
Amended by: [ADR-0884](workspace-folders/0884-look-at-every-folder-before-an-owners-removal-takes-the-first.md) (every folder is looked at before the first goes)
Related: [ADR-0703](0703-let-nothing-of-lervos-keep-a-finished-worktree.md), [ADR-0868](0868-carry-out-what-git-ignores-instead-of-sorting-it.md)

## Context

Two paths remove a conversation's worktree. The close of a finished conversation looks for anything that may be the only copy, and keeps or carries it. The owner's own removal read only `git status`, and then ran `git worktree remove`, which deletes whatever Git ignores.

So a repository in an ignored directory was deleted with its uncommitted work, and nothing said so. Agents make such copies: on 2026-12-22, one project on the owner's Mac had 361 nested worktrees under ignored `.local/` directories. An `.env` file, and commits only the worktree's reflog reached, were lost the same way. The code shows this path; no loss was reported.

## Decision

1. **One look for both.** The owner's removal looks at each worktree through the check the finished close uses, before it copies or removes anything.
2. **What cannot be kept refuses the removal.** The code is `workspace_holds_only_copy`, with the close's reason and the path. The close leaves such a worktree and closes the conversation; an owner who asked for the removal is told why it did not happen.
3. **What can be kept is kept.** Ignored files without a tool's mark are carried out, and commits only the reflog reaches get a ref, for 30 days, in the report of the finished close. A removal with nothing to keep writes no entry.
4. **Changes the owner discards stay with their own copy.** `--discard-changes` still keeps them under `refs/lervo/retired-changes/` for up to 14 days. Only the check for uncommitted changes is skipped then. The copy starts from the worktree's index and not from `HEAD`, so it also holds a file Git ignores that was added by force, which neither the carried files nor `git add --all` covers. Staged text that differs from both `HEAD` and the file is the copy's second parent.
5. **The report does not say who removed it.** Its line covers conversations "closed, finished or removed by the owner", so an owner's removal is not described as Lervo's.

## Consequences

- An ignored directory with another repository refuses the removal even when that repository is clean. The check does not look into it.
- A rebase or merge in progress, a change hidden by an index flag, a ref only the worktree has, and more than 64 commits only its reflog reaches also refuse.
- A worktree with submodules refuses, also with `--discard-changes`, which removed one before. Without it, Git itself already refused to remove such a worktree.
- Most workspaces hold ignored files of Lervo's own, so most removals now write an entry. When the report cannot be read, those removals refuse with `conversation_not_recorded`.
- There is no switch to remove such a workspace anyway. The owner moves the repository out or deletes it first.
