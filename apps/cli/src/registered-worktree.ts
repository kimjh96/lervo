// Whether a repository counts one folder among its linked worktrees, read from what Git keeps
// about that folder. `git worktree list` answers the same for every worktree at once, so its time
// grows with worktrees nobody asked about: 95 ms for a project with 465 of them (2026-12-25).
import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { gitDirectory } from "./git-directory-markers.js";

/** The path a Git file holds, from the folder that holds the file; null when it cannot be read. */
async function namedPath(directory: string, name: string): Promise<string | null> {
  const content = await readFile(resolve(directory, name), "utf8").catch(() => null);
  return content === null ? null : resolve(directory, content.trim());
}

/** The folder where the repository of the checkout `root` keeps its linked worktrees' entries. */
async function worktreeEntries(root: string): Promise<string | null> {
  const own = await gitDirectory(root);
  if (own === null) return null;
  // Only a linked worktree's Git directory names another as the shared one.
  return realpath(resolve((await namedPath(own, "commondir")) ?? own, "worktrees")).catch(
    () => null,
  );
}

/**
 * True when the repository of `root` has an entry for the linked worktree at `path`, and the
 * folder there names that entry: `git worktree list` then lists it. False says only that this did
 * not show it, as for a worktree whose folder is gone, which Git may still list; the caller asks
 * the listing.
 */
export async function isRegisteredWorktree(root: string, path: string): Promise<boolean> {
  try {
    const [entries, named] = await Promise.all([worktreeEntries(root), gitDirectory(path)]);
    if (entries === null || named === null) return false;
    const entry = await realpath(named);
    if (dirname(entry) !== entries) return false;
    const standsAt = await namedPath(entry, "gitdir");
    if (standsAt === null || basename(standsAt) !== ".git") return false;
    return (await realpath(dirname(standsAt))) === (await realpath(path));
  } catch {
    return false;
  }
}
