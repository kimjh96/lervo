// Where a hosted session works (Lervo ADE sessions, "Hosted launches"): the worktree Lervo made
// for the branch its launch record names. A launch record keeps the branch, not the path, and a
// session may check out another branch in its worktree, so the branch checked out there does not
// say whose worktree it is. On 2026-11-30 such a worktree read as gone: a conversation's turns
// failed with `workspace_not_found`, and a member's next mention prepared a second workspace and
// session beside the one that worked (GitHub issue 742).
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
