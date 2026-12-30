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

import { TERMINAL_HOOK_LIMITS } from "./terminal-hook-limits.js";
import { turnGit, unlessGitFails } from "./terminal-turn-git.js";
import { commitsOutside, uncarriedCommits } from "./written-carried-commits.js";

/** The largest file read for a written line; whether a larger one still holds it is unknown. */
const MAXIMUM_FILE_BYTES = 4 * 1024 * 1024;
/** The most lines kept of those that hold one quote, and the most characters kept of each. */
const KEPT_LINES = 8;
const KEPT_LINE_CHARACTERS = 400;

/** The checkout whose record is read, and where the record is kept. */
export interface WrittenCheckout {
  evidenceRoot: string;
  executionRoot: string;
}

/** Where the files and Git of a checkout are read. */
export interface CheckoutReading {
  readonly root: string;
  /** The checkout was removed, as a linked worktree is after its work; the main one reads for it. */
  readonly removed: boolean;
}

/** A checkout that cannot be looked at is not known to be removed, and is read where it was. */
export async function checkoutReading({
  evidenceRoot,
  executionRoot,
}: WrittenCheckout): Promise<CheckoutReading> {
  try {
    await lstat(executionRoot);
  } catch (error) {
    if (isAbsence(error)) return { root: evidenceRoot, removed: true };
  }
  return { root: executionRoot, removed: false };
}

/** Whether a read failed since nothing stands at its path. */
function isAbsence(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function askGit(root: string, args: string[]): Promise<string | null> {
  const output = await unlessGitFails(
    turnGit(root, args, performance.now() + TERMINAL_HOOK_LIMITS.writtenHeadGit),
  );
  return output?.trim() || null;
}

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
    return isAbsence(error) ? null : undefined;
  }
}

/** Where the checkout is, and the commits it does not stand on, as the record and Git say. */
interface Standing {
  readonly branch: string | null;
  readonly head: string | null;
  readonly outside: Set<string>;
  /** Git's new answers of commits outside HEAD, for the record to keep; null when it gave none. */
  said: OutsideHead | null;
  /** Git was asked where some commits stand and did not say. */
  gitSilent: boolean;
}

const onBranch = ({ branch }: WrittenBreak, standing: Standing) =>
  branch !== null && branch === standing.branch;

/**
 * Which commits of `items` the checkout stands on: those made on its branch, which may have amended
 * them since, and those HEAD contains, whatever branch is checked out. Git is asked only of the
 * commits `known` does not already place outside this HEAD.
 */
async function standsOn(
  root: string,
  items: readonly WrittenBreak[],
  known: OutsideHead | undefined,
): Promise<Standing> {
  const [branch, head] = await Promise.all([checkedOutBranch(root), checkedOutHead(root)]);
  const outside = new Set(known !== undefined && known.head === head ? known.commits : []);
  const standing: Standing = { branch, head, outside, said: null, gitSilent: false };
  const elsewhere = items.filter((item) => !onBranch(item, standing)).map(({ commit }) => commit);
  const unasked = [...new Set(elsewhere)].filter((commit) => !outside.has(commit));
  if (unasked.length === 0) return standing;
  const found =
    head === null
      ? null
      : await unlessGitFails(
          commitsOutside(
            root,
            head,
            unasked,
            performance.now() + TERMINAL_HOOK_LIMITS.writtenHeadGit,
          ),
        );
  // Where Git does not say, a commit is on no HEAD that is known to hold it.
  for (const commit of found ?? unasked) outside.add(commit);
  if (head !== null && found !== null) standing.said = { head, commits: found };
  else standing.gitSilent = true;
  return standing;
}

/**
 * Notes in `standing` which commits of the `missing` lines the checked-out branch no longer carries,
 * since a line that is not there says nothing of those. Where Git does not say, it is none it is
 * known to carry, and the record keeps no answer.
 */
async function noteUncarried(
  root: string,
  missing: readonly WrittenBreak[],
  standing: Standing,
): Promise<void> {
  const { branch, head, outside } = standing;
  const unasked = [...new Set(missing.map(({ commit }) => commit))].filter(
    (commit) => !outside.has(commit),
  );
  if (unasked.length === 0) return;
  const tip = head === null ? null : { ref: `refs/heads/${branch}`, tip: head };
  const lost =
    tip &&
    (await unlessGitFails(
      uncarriedCommits(root, tip, unasked, performance.now() + TERMINAL_HOOK_LIMITS.writtenHeadGit),
    ));
  for (const commit of lost ?? unasked) outside.add(commit);
  if (head !== null && lost !== null)
    standing.said = { head, commits: [...(standing.said?.commits ?? []), ...lost] };
  else standing.gitSilent = true;
}

/** How the lines of some breaks stand now, and what Git newly said of HEAD, for the record to keep. */
export interface WrittenLinesLook extends WrittenPlaces {
  said: OutsideHead | null;
  /** Git did not say where some commits stand, so a `not_looked` line may stand here all the same. */
  readonly gitSilent: boolean;
  /** The branch the checkout is on; null for a detached HEAD. */
  readonly branch: string | null;
}

/** The look at a checkout that was removed: its files say nothing, and only a branch may. */
export const REMOVED_CHECKOUT_LOOK: WrittenLinesLook = {
  presence: () => "not_looked",
  lines: () => null,
  said: null,
  gitSilent: false,
  branch: null,
};

/** The whole lines of `text` that `quote` stands on, each as often as it does, however long. */
export function wholeLinesHolding(text: string, quote: string): string[] {
  const lines: string[] = [];
  for (let at = text.indexOf(quote); at >= 0 && lines.length < KEPT_LINES;) {
    const from = text.lastIndexOf("\n", at) + 1;
    const end = text.indexOf("\n", at + quote.length);
    const until = end < 0 ? text.length : end;
    lines.push(text.slice(from, until).trim());
    at = text.indexOf(quote, until);
  }
  return lines;
}

/** The same lines, each cut to what a record keeps of it. */
export const linesHolding = (text: string, quote: string): string[] =>
  wholeLinesHolding(text, quote).map((line) => line.slice(0, KEPT_LINE_CHARACTERS));

/**
 * Whether the line of each of `items` stands in its file now. Where the checkout does not stand on
 * its commit, or its branch no longer carries that commit, a line that is not there says nothing, so
 * that one is `not_looked`. `known` is what the record keeps of Git's earlier answer.
 */
export async function writtenLinesNow(
  root: string,
  items: readonly WrittenBreak[],
  known?: OutsideHead,
): Promise<WrittenLinesLook> {
  const standing = await standsOn(root, items, known);
  const { outside } = standing;
  const here = items.filter((item) => onBranch(item, standing) || !outside.has(item.commit));
  const texts = new Map(
    await Promise.all(
      [...new Set(here.map(({ path }) => path))].map(
        async (path) => [path, await textOf(resolve(root, path))] as const,
      ),
    ),
  );
  const isMissing = ({ path, quote }: WrittenBreak) => {
    const text = texts.get(path);
    return text === null || text?.includes(quote) === false;
  };
  const missing = here.filter((item) => onBranch(item, standing) && isMissing(item));
  await noteUncarried(root, missing, standing);
  const looked = new Set(
    here.filter((item) => !outside.has(item.commit) || !isMissing(item)).map(({ id }) => id),
  );
  const presence = (item: WrittenBreak): WrittenLinePresence => {
    if (!looked.has(item.id)) return "not_looked";
    if (texts.get(item.path) === undefined) return "unknown";
    return isMissing(item) ? "gone" : "present";
  };
  const lines = ({ id, path, quote }: WrittenBreak): string[] | null => {
    const text = looked.has(id) ? texts.get(path) : undefined;
    return typeof text === "string" ? linesHolding(text, quote) : null;
  };
  const { said, gitSilent, branch } = standing;
  return { presence, lines, said, gitSilent, branch };
}
