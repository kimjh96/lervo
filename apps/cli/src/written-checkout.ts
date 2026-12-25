// ADR-0968: how a checkout stands now, for the check of what its commits wrote: the commit and branch
// it is on, and whether a written line is still in its file. Read from files; Git answers only for
// a repository whose files do not say.
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { gitCheckedOutBranchFromFiles, gitHeadFromFiles } from "@lervo/orchestrator";
import type { WrittenBreak, WrittenLinePresence } from "@lervo/repository-knowledge-runtime";

import { turnGit } from "./terminal-turn-git.js";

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

/**
 * Which of `items` the checkout stands on: those made on its branch, which may have amended their
 * commit since, and those whose commit HEAD contains, whatever branch is checked out. A commit Git no
 * longer has is on no HEAD, so its line is looked for wherever the checkout is.
 */
async function standsOn(
  root: string,
  items: readonly WrittenBreak[],
): Promise<(item: WrittenBreak) => boolean> {
  const branch = await checkedOutBranch(root);
  const onBranch = (item: WrittenBreak) => item.branch !== null && item.branch === branch;
  const elsewhere = [...new Set(items.flatMap((item) => (onBranch(item) ? [] : [item.commit])))];
  const outside = elsewhere.length === 0 ? null : await commitsOutsideHead(root, elsewhere);
  return (item) => onBranch(item) || (outside !== null && !outside.has(item.commit));
}

/** Those of `commits` that HEAD does not contain, among others; null when Git does not say. */
const commitsOutsideHead = (root: string, commits: readonly string[]) =>
  turnGit(
    root,
    ["rev-list", "--ignore-missing", ...commits, "--not", "HEAD"],
    performance.now() + HEAD_GIT_MS,
  ).then(
    (output) => new Set(output.split("\n")),
    () => null,
  );

/**
 * Whether the line of each of `items` stands in its file now. Where the checkout does not stand on
 * its commit, a line that is not there says nothing, so that one is `not_looked`.
 */
export async function writtenLinesNow(
  root: string,
  items: readonly WrittenBreak[],
): Promise<(item: WrittenBreak) => WrittenLinePresence> {
  const isHere = await standsOn(root, items);
  const here = items.filter(isHere);
  const looked = new Set(here.map(({ id }) => id));
  const texts = new Map(
    await Promise.all(
      [...new Set(here.map(({ path }) => path))].map(
        async (path) => [path, await textOf(resolve(root, path))] as const,
      ),
    ),
  );
  return ({ id, path, quote }) => {
    if (!looked.has(id)) return "not_looked";
    const text = texts.get(path);
    if (text === undefined) return "unknown";
    return text?.includes(quote) === true ? "present" : "gone";
  };
}
