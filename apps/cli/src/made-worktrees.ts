// Which of a repository's worktrees Lervo made (ADR-0869): those that stand at a path it derives
// for a `lervo/...` branch. A folder someone else made for such a branch stands elsewhere, so only
// these are ever removed by a close.
import { realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { HOSTED_BRANCH } from "./hosted-workspace-retire.js";
import { workspacePathFor } from "./workspace-start.js";
import {
  listWorktrees,
  type WorktreeListing,
  worktreesUnreadable,
} from "./workspace-start-effects.js";

const real = (path: string) => realpath(path).catch(() => path);

/** The real path of a folder, or null when none is there. One that cannot be read fails. */
async function standing(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw worktreesUnreadable(path, error);
  }
}

/** Where Lervo makes the worktree of a branch, and where it did before Lervo 0.47.9. */
function madePaths(root: string, branch: string): readonly string[] {
  const made = workspacePathFor(root, branch);
  return [made, resolve(dirname(root), `${basename(root)}-wt`, basename(made))];
}

/** The real path of each worktree Lervo made, with the branch it was made for. */
export async function madeWorktrees(
  listing: WorktreeListing,
  root: string,
): Promise<Map<string, string>> {
  const made = new Map<string, string>();
  for (const path of listing.paths) {
    const branch = `lervo/${basename(path)}`;
    if (!HOSTED_BRANCH.test(branch)) continue;
    const worktree = await real(path);
    if ((await Promise.all(madePaths(root, branch).map(real))).includes(worktree))
      made.set(worktree, branch);
  }
  return made;
}

/**
 * The worktree Lervo made for `branch`, whatever it has checked out now, or null. One that only
 * has the branch checked out is somebody's own, and is not found here. Fails with
 * `worktrees_unreadable` when Git or the folder cannot be read.
 */
export async function madeWorktreeOf(root: string, branch: string): Promise<string | null> {
  const listing = await listWorktrees(root);
  const registered = new Set(await Promise.all([...listing.paths].map(real)));
  for (const path of madePaths(root, branch))
    if (registered.has((await standing(path)) ?? path) || listing.paths.has(path)) return path;
  return null;
}

/**
 * The folders on disk that have `branch` checked out, or bear its name, where Lervo makes no
 * worktree: somebody's own, or one made before the workspaces home moved. Lervo removes none of
 * them, so a removal names them. Fails with `worktrees_unreadable` when Git or one of those folders
 * cannot be read.
 */
export async function worktreesElsewhere(root: string, branch: string): Promise<string[]> {
  const listing = await listWorktrees(root);
  const made = await Promise.all(madePaths(root, branch).map(real));
  const name = basename(workspacePathFor(root, branch));
  const elsewhere: string[] = [];
  for (const path of listing.paths) {
    if (listing.byBranch.get(branch) !== path && basename(path) !== name) continue;
    // One whose folder is gone only waits for Git to prune it.
    const worktree = await standing(path);
    if (worktree !== null && !made.includes(worktree)) elsewhere.push(worktree);
  }
  return elsewhere;
}
