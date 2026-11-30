// Where a hosted session works (Lervo ADE sessions, "Hosted launches"): the worktree Lervo made
// for the branch its launch record names. A launch record keeps the branch, not the path, and a
// session may check out another branch in its worktree, so the branch checked out there does not
// say whose worktree it is. On 2026-11-30 such a worktree read as gone: a conversation's turns
// failed with `workspace_not_found`, and a member's next mention prepared a second workspace and
// session beside the one that worked (GitHub issue 742).
import { stat } from "node:fs/promises";

import { CommandFailure } from "./command-error-output.js";
import { workspacePathFor } from "./workspace-start.js";
import { listWorktrees, type WorktreeListing } from "./workspace-start-effects.js";

/**
 * The worktree of a session whose launch record names `branch`: the one at the path Lervo
 * derives from that branch, whatever it has checked out now; else the one that has the branch
 * checked out, as for a worktree made under another workspaces home; else null.
 */
export function worktreeIn(
  listing: WorktreeListing,
  repositoryRoot: string,
  branch: string,
): string | null {
  const made = workspacePathFor(repositoryRoot, branch);
  return listing.paths.has(made) ? made : (listing.byBranch.get(branch) ?? null);
}

/** The worktree of a session whose launch record names `branch`, from one worktree listing. */
export async function worktreeOfRecord(
  repositoryRoot: string,
  record: { readonly branch: string },
): Promise<string | null> {
  return worktreeIn(await listWorktrees(repositoryRoot), repositoryRoot, record.branch);
}

/**
 * Why a session's worktree cannot be found. `missing`: nothing stands at the path Lervo derives
 * for it. `foreign`: something stands there, and the repository does not count it among its
 * worktrees, as after Git pruned the worktree's entry or the directory was put there by hand.
 * It may hold work, so it is never read as gone.
 */
export type AbsentWorktree = "missing" | "foreign";

/**
 * Why the worktree of a session whose launch record names `branch` cannot be found. The
 * repository's own listing decides what is a worktree; this only says what else stands there.
 */
export async function absentWorktree(
  repositoryRoot: string,
  record: { readonly branch: string },
): Promise<AbsentWorktree> {
  const made = workspacePathFor(repositoryRoot, record.branch);
  return (await stat(made).then(
    () => true,
    () => false,
  ))
    ? "foreign"
    : "missing";
}

/**
 * The failure of a request that needs a worktree the repository does not list, though something
 * stands at its path. Nothing is prepared in its place: a second workspace would leave whatever
 * the directory holds behind (GitHub issue 742).
 */
export function foreignWorktreeFailure(
  repositoryRoot: string,
  record: { readonly branch: string },
): CommandFailure {
  const path = workspacePathFor(repositoryRoot, record.branch);
  return new CommandFailure(
    "workspace_worktree_foreign",
    `${path} exists, but the project's repository does not list it as a worktree. ` +
      "Lervo prepares nothing in its place; restore the worktree or move the directory away.",
  );
}
