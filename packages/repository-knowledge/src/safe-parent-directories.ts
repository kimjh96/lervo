import { lstat, mkdir, rmdir } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";

import { syncDirectory } from "@lervo/filesystem-durability";

import { RepositoryKnowledgeError } from "./types.js";

/**
 * Makes every directory down to `target`'s, and refuses one that is no directory of its own. Another
 * writer may make the same directory at the same moment, as a new worktree's cache does; that one
 * is checked like any that was there before.
 */
export async function ensureSafeParent(root: string, target: string): Promise<void> {
  const child = relative(root, dirname(target));
  let current = root;
  for (const segment of child.split(sep).filter(Boolean)) {
    const parent = current;
    current = resolve(current, segment);
    const found = await lstat(current).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      await mkdir(current, { mode: 0o700 }).catch((failure: NodeJS.ErrnoException) => {
        if (failure.code !== "EEXIST") throw failure;
      });
      await syncDirectory(parent);
      return lstat(current);
    });
    if (!found.isDirectory() || found.isSymbolicLink())
      throw new RepositoryKnowledgeError(
        "knowledge_source_unsafe",
        "The knowledge output parent is not a safe physical directory.",
      );
  }
}

/** Removes empty folders from `start` upward, and stops at the root or the first one in use. */
export async function pruneEmptyParents(root: string, start: string): Promise<void> {
  let current = start;
  while (current !== root) {
    const child = relative(root, current);
    if (child === ".." || child.startsWith(`..${sep}`)) return;
    try {
      const stats = await lstat(current);
      if (!stats.isDirectory() || stats.isSymbolicLink()) return;
      await rmdir(current);
      current = dirname(current);
    } catch (error) {
      if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? ""))
        return;
      throw error;
    }
  }
}
