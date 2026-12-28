// ADR-0968: how a checkout stands now, for the check of what its commits wrote: the commit and branch
// it is on, and whether a written line is still in its file. Read from files; Git answers only for
// a repository whose files do not say.
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { gitCheckedOutBranchFromFiles, gitHeadFromFiles } from "@lervo/orchestrator";
import type {
  OutsideHead,
  WrittenBreak,
  WrittenLinePresence,
  WrittenPlaces,
} from "@lervo/repository-knowledge-runtime";

import { turnGit } from "./terminal-turn-git.js";

/** How long Git may take to name HEAD where the repository's files do not. */
const HEAD_GIT_MS = 200;
/** The largest file read for a written line; whether a larger one still holds it is unknown. */
const MAXIMUM_FILE_BYTES = 4 * 1024 * 1024;
/** The most lines kept of those that hold one quote, and the most characters kept of each. */
const KEPT_LINES = 8;
const KEPT_LINE_CHARACTERS = 400;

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

/** Those of `commits` that the commit `head` does not contain; null when Git does not say. */
async function commitsOutside(
  root: string,
  head: string,
  commits: readonly string[],
): Promise<string[] | null> {
  const listed = await turnGit(
    root,
    ["rev-list", "--ignore-missing", ...commits, "--not", head],
    performance.now() + HEAD_GIT_MS,
  ).then(
    (output) => new Set(output.split("\n")),
    () => null,
  );
  return listed && commits.filter((commit) => listed.has(commit));
}

/**
 * Which of `items` the checkout stands on: those made on its branch, which may have amended their
 * commit since, and those whose commit HEAD contains, whatever branch is checked out. A commit Git no
 * longer has is on no HEAD, so its line is looked for wherever the checkout is. Git is asked only of
 * the commits `known` does not already place outside this HEAD, and `said` is its answer.
 */
async function standsOn(
  root: string,
  items: readonly WrittenBreak[],
  known: OutsideHead | undefined,
): Promise<{ isHere: (item: WrittenBreak) => boolean; said: OutsideHead | null }> {
  const branch = await checkedOutBranch(root);
  const onBranch = (item: WrittenBreak) => item.branch !== null && item.branch === branch;
  const elsewhere = [...new Set(items.flatMap((item) => (onBranch(item) ? [] : [item.commit])))];
  if (elsewhere.length === 0) return { isHere: () => true, said: null };
  const head = await checkedOutHead(root);
  const outside = new Set(known !== undefined && known.head === head ? known.commits : []);
  const unasked = elsewhere.filter((commit) => !outside.has(commit));
  const found =
    head === null || unasked.length === 0 ? null : await commitsOutside(root, head, unasked);
  // Where Git does not say, a commit is on no HEAD that is known to hold it.
  for (const commit of found ?? unasked) outside.add(commit);
  return {
    isHere: (item) => onBranch(item) || !outside.has(item.commit),
    said: head === null || found === null ? null : { head, commits: found },
  };
}

/** How the lines of some breaks stand now, and what Git newly said of HEAD, for the record to keep. */
export interface WrittenLinesLook extends WrittenPlaces {
  said: OutsideHead | null;
}

/** The whole lines of `text` that `quote` stands on, each as often as it does. */
export function linesHolding(text: string, quote: string): string[] {
  const lines: string[] = [];
  for (let at = text.indexOf(quote); at >= 0 && lines.length < KEPT_LINES;) {
    const from = text.lastIndexOf("\n", at) + 1;
    const end = text.indexOf("\n", at + quote.length);
    const until = end < 0 ? text.length : end;
    lines.push(text.slice(from, until).trim().slice(0, KEPT_LINE_CHARACTERS));
    at = text.indexOf(quote, until);
  }
  return lines;
}

/**
 * Whether the line of each of `items` stands in its file now. Where the checkout does not stand on
 * its commit, a line that is not there says nothing, so that one is `not_looked`. `known` is what the
 * record keeps of Git's earlier answer.
 */
export async function writtenLinesNow(
  root: string,
  items: readonly WrittenBreak[],
  known?: OutsideHead,
): Promise<WrittenLinesLook> {
  const { isHere, said } = await standsOn(root, items, known);
  const here = items.filter(isHere);
  const looked = new Set(here.map(({ id }) => id));
  const texts = new Map(
    await Promise.all(
      [...new Set(here.map(({ path }) => path))].map(
        async (path) => [path, await textOf(resolve(root, path))] as const,
      ),
    ),
  );
  const presence = ({ id, path, quote }: WrittenBreak): WrittenLinePresence => {
    if (!looked.has(id)) return "not_looked";
    const text = texts.get(path);
    if (text === undefined) return "unknown";
    return text?.includes(quote) === true ? "present" : "gone";
  };
  const lines = ({ id, path, quote }: WrittenBreak): string[] | null => {
    const text = looked.has(id) ? texts.get(path) : undefined;
    return typeof text === "string" ? linesHolding(text, quote) : null;
  };
  return { presence, lines, said };
}
