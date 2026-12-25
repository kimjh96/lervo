import { dirname, resolve, sep } from "node:path";
import { listEmptyRepositoryDirectories } from "./repository-change-empty-directories.js";
import type { RepositoryChangeGit } from "./repository-change-git.js";

const maximumDirectories = 4_096;

/**
 * Lists the directories whose direct children are watched: source parents, empty directories a
 * source file may arrive in, and Git coordinate directories.
 */
export async function listRepositoryChangeDirectories(input: {
  root: string;
  state: string;
  gitRoots: ReadonlySet<string>;
  commonDirectory: string;
  git: RepositoryChangeGit;
}): Promise<Set<string>> {
  const { root, commonDirectory, git } = input;
  const [listed, empty] = await Promise.all([
    git.read(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]),
    listEmptyRepositoryDirectories(root, git),
  ]);
  const paths = listed.split("\0").filter(Boolean);
  const directories = new Set([
    root,
    input.state,
    ...input.gitRoots,
    resolve(commonDirectory, "refs"),
    resolve(commonDirectory, "refs/heads"),
    // ADR-0602: `info/exclude` and `info/attributes` change which files count, like `.gitignore`.
    resolve(commonDirectory, "info"),
  ]);
  const addWithParents = (directory: string) => {
    let current = directory;
    while (current !== root && current.startsWith(`${root}${sep}`)) {
      directories.add(current);
      current = dirname(current);
    }
  };
  for (const path of paths) addWithParents(dirname(resolve(root, path)));
  for (const directory of empty) addWithParents(directory);
  for (const reference of (await git.read(["for-each-ref", "--format=%(refname)", "refs/heads"]))
    .trim()
    .split("\n")
    .filter(Boolean)) {
    let parent = dirname(resolve(commonDirectory, reference));
    while (parent.startsWith(`${commonDirectory}${sep}refs${sep}heads`)) {
      directories.add(parent);
      parent = dirname(parent);
    }
  }
  if (directories.size > maximumDirectories)
    throw new Error("Repository watcher directory limit exceeded.");
  return directories;
}
