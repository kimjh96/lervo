// Which of a repository's worktrees Lervo made (ADR-0869): those that stand at the path it derives
// for a `lervo/...` branch. A folder someone else made for such a branch stands elsewhere.
import { realpath } from "node:fs/promises";
import { basename } from "node:path";

import { HOSTED_BRANCH } from "./hosted-workspace-retire.js";
import { workspacePathFor } from "./workspace-start.js";
import type { WorktreeListing } from "./workspace-start-effects.js";

const real = (path: string) => realpath(path).catch(() => path);

/** The real path of each worktree Lervo made, with the branch it was made for. */
export async function madeWorktrees(
  listing: WorktreeListing,
  root: string,
): Promise<Map<string, string>> {
  const made = new Map<string, string>();
  for (const path of listing.paths) {
    const branch = `lervo/${basename(path)}`;
    const worktree = await real(path);
    if (HOSTED_BRANCH.test(branch) && (await real(workspacePathFor(root, branch))) === worktree)
      made.set(worktree, branch);
  }
  return made;
}
