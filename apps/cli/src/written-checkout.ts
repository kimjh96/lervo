// ADR-0966: how a checkout stands now, for the check of what its commits wrote: the commit and branch
// it is on, and whether a written line is still in its file. Read from files; Git answers only for
// a repository whose files do not say.
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { gitCheckedOutBranchFromFiles, gitHeadFromFiles } from "@lervo/orchestrator";
import type { WrittenBreak, WrittenLinePresence } from "@lervo/repository-knowledge-runtime";

import { turnGit } from "./terminal-turn-authored-files.js";

/** How long Git may take to name HEAD where the repository's files do not. */
const HEAD_GIT_MS = 200;
/** The largest file read for a written line; whether a larger one still holds it is unknown. */
const MAXIMUM_FILE_BYTES = 4 * 1024 * 1024;

const askGit = (root: string, args: string[]): Promise<string | null> =>
  turnGit(root, args, performance.now() + HEAD_GIT_MS).then(
    (output) => output.trim() || null,
    () => null,
  );

/** The commit the checkout is on; null when neither its files nor Git name one. */
export async function checkedOutHead(root: string): Promise<string | null> {
  return (await gitHeadFromFiles(root)) ?? askGit(root, ["rev-parse", "--verify", "-q", "HEAD"]);
}

/** The branch the checkout is on; null for a detached HEAD. */
export async function checkedOutBranch(root: string): Promise<string | null> {
  const branch = await gitCheckedOutBranchFromFiles(root);
  return branch === undefined ? askGit(root, ["symbolic-ref", "--short", "-q", "HEAD"]) : branch;
}

/** The file's text; null when there is no such file, undefined when it cannot be read. */
async function textOf(path: string): Promise<string | null | undefined> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size > MAXIMUM_FILE_BYTES) return undefined;
    return await readFile(path, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR" ? null : undefined;
  }
}

/** Whether the line of each of `items` stands in its file now, for those found on `branch`. */
export async function writtenLinesNow(
  root: string,
  branch: string | null,
  items: readonly WrittenBreak[],
): Promise<(item: WrittenBreak) => WrittenLinePresence> {
  const paths = new Set(items.filter((item) => item.branch === branch).map(({ path }) => path));
  const texts = new Map(
    await Promise.all(
      [...paths].map(async (path) => [path, await textOf(resolve(root, path))] as const),
    ),
  );
  return (item) => {
    const text = item.branch === branch ? texts.get(item.path) : undefined;
    if (text === undefined) return "unknown";
    return text?.includes(item.quote) === true ? "present" : "gone";
  };
}
