// Whether a checkout's own files show a repository. Asked when Git gave no coordinates, since a Git
// that could not start, ran out of time, or could not open a file looks the same as "no repository".
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Either one tells a repository's directory from an empty one, also when the other was lost. */
const REPOSITORY_PARTS = ["HEAD", "objects"] as const;
const GIT_FILE_TARGET = /^gitdir: (.+)$/mu;

function isAbsent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function present<T>(reading: Promise<T>): Promise<T | null> {
  return reading.catch((error: unknown) => {
    if (isAbsent(error)) return null;
    throw error;
  });
}

async function holdsRepository(gitDirectory: string): Promise<boolean> {
  const parts = await Promise.all(
    REPOSITORY_PARTS.map((name) => present(lstat(resolve(gitDirectory, name)))),
  );
  return parts.some((part) => part !== null);
}

/** Whether the directory a `.git` file names still exists. */
async function namesDirectory(gitFile: string): Promise<boolean> {
  const target = GIT_FILE_TARGET.exec(await readFile(gitFile, "utf8"))?.[1];
  return target !== undefined && (await present(stat(resolve(dirname(gitFile), target)))) !== null;
}

/**
 * The `.git` by which Git's discovery from `root` meets a repository, or null when it meets none: a
 * directory that holds one, or a file whose directory still exists. It looks upward on one
 * filesystem, as Git does. A worktree whose Git directory was removed is in none. What cannot be
 * read throws, so that it never reads as outside Git.
 */
export async function repositoryMarker(root: string): Promise<string | null> {
  let current = await realpath(root);
  const { dev } = await stat(current);
  for (;;) {
    const marker = resolve(current, ".git");
    const found = await present(stat(marker));
    if (found?.isFile()) return (await namesDirectory(marker)) ? marker : null;
    if (found?.isDirectory() && (await holdsRepository(marker))) return marker;
    const parent = dirname(current);
    if (parent === current || (await stat(parent)).dev !== dev) return null;
    current = parent;
  }
}
