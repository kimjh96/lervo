import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { RepositoryChangeGit } from "./repository-change-git.js";

/** A directory that went away, or that this user cannot read, holds no file Git would list either. */
const unlistedCodes = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM"]);

async function entriesOf(directory: string): Promise<Dirent[] | undefined> {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (unlistedCodes.has((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

/**
 * Lists the directories that hold nothing and that Git does not ignore.
 *
 * Git lists files, so a directory without one appears in no file list. `git ls-files --directory`
 * names the topmost untracked directories, and this reads down from those. Only a directory with
 * no entry counts: one that holds only ignored files, such as `.lervo/run`, would otherwise report
 * every change to them. Another repository inside the checkout is not read.
 */
export async function listEmptyRepositoryDirectories(
  root: string,
  git: RepositoryChangeGit,
): Promise<string[]> {
  let level = (await git.read(["ls-files", "--others", "--exclude-standard", "--directory", "-z"]))
    .split("\0")
    .filter((path) => path.endsWith("/"));
  const empty: string[] = [];
  while (level.length > 0) {
    const children: string[] = [];
    const listed = await Promise.all(
      level.map(async (directory) => ({
        directory,
        entries: await entriesOf(resolve(root, directory)),
      })),
    );
    for (const { directory, entries } of listed) {
      if (entries === undefined || entries.some((entry) => entry.name === ".git")) continue;
      if (entries.length === 0) empty.push(resolve(root, directory));
      for (const entry of entries)
        if (entry.isDirectory()) children.push(join(directory, entry.name));
    }
    const skipped = children.length === 0 ? new Set<string>() : await git.ignored(children);
    level = children.filter((path) => !skipped.has(path));
  }
  return empty;
}
