// The files a checkout shows as changed (ADR-0886): what a command wrote is read from the work
// tree after it ran, never guessed from the program it ran. A read that fails is null, never an
// empty list, so a caller cannot take an unfinished look for one that found nothing.
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import { porcelainPaths } from "./session-work-paths.js";

const run = promisify(execFile);
/** How long one Git read of a look may take before the look counts as failed. */
const LOOK_TIMEOUT_MS = 1_000;
const MAXIMUM_LOOK_BYTES = 8 * 1024 * 1024;

const git = async (executionRoot: string, args: readonly string[]): Promise<string> =>
  (
    await run("git", ["--no-optional-locks", ...args], {
      cwd: executionRoot,
      timeout: LOOK_TIMEOUT_MS,
      maxBuffer: MAXIMUM_LOOK_BYTES,
    })
  ).stdout;

/** Whether Git answers yes to a question its exit code answers; a Git that cannot say rejects. */
async function holds(executionRoot: string, args: readonly string[]): Promise<boolean> {
  try {
    await git(executionRoot, args);
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
}

const named = (executionRoot: string, revision: string) =>
  holds(executionRoot, ["rev-parse", "-q", "--verify", revision]);

/**
 * The repository-relative paths that differ from the last commit, untracked files included and
 * ignored ones not, or null when Git could not say in time. A renamed file has both its names.
 * While a merge waits for its commit, a file that is as the merged branch has it is that
 * branch's work and is left out.
 */
async function changedCheckoutPaths(executionRoot: string): Promise<string[] | null> {
  try {
    const status = await git(executionRoot, [
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=all",
      "--no-renames",
    ]);
    const paths = porcelainPaths(status);
    if (paths.length === 0 || !(await named(executionRoot, "MERGE_HEAD"))) return paths;
    const [differing, untracked] = await Promise.all([
      git(executionRoot, ["diff", "--name-only", "--no-renames", "-z", "MERGE_HEAD"]),
      git(executionRoot, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    const own = new Set([...differing.split("\0"), ...untracked.split("\0")]);
    return paths.filter((path) => own.has(path));
  } catch {
    return null;
  }
}

/** Starts each commit in the log's output; a byte no path Git lists is expected to hold. */
const COMMIT_MARK = "\u0001";

/** One write of a file, at the latest time it can have happened, in milliseconds. */
export interface WrittenFile {
  path: string;
  at: number;
}

/**
 * The files of the commits made in this checkout at `since` or later, deleted files included. They
 * are read from the log of where HEAD has been, so a commit is seen after its branch is left too.
 * A commit HEAD only moved to, such as a pulled one, is older and left out; a merge names only the
 * files it has as neither side did. A checkout with commits but no such log rejects.
 */
async function pathsCommittedSince(executionRoot: string, since: Date): Promise<WrittenFile[]> {
  // Git keeps whole seconds.
  const from = Math.floor(since.getTime() / 1_000);
  const [kept, read] = await Promise.allSettled([
    holds(executionRoot, ["reflog", "exists", "HEAD"]),
    git(executionRoot, [
      // A setting of the owner's may leave out the files of a commit without a parent.
      "-c",
      "log.showRoot=true",
      "log",
      "--walk-reflogs",
      `--since=${String(from)}`,
      "-c",
      "--name-only",
      "--no-renames",
      "-z",
      "--format=%x01%ct",
      "HEAD",
    ]),
  ]);
  if (kept.status === "rejected") throw kept.reason;
  // Without the log Git answers with no commits, which says nothing about whether there are any.
  if (!kept.value) {
    if (await named(executionRoot, "HEAD")) throw new Error("This checkout keeps no log of HEAD.");
    return [];
  }
  if (read.status === "rejected") throw read.reason;
  return read.value
    .split(COMMIT_MARK)
    .slice(1)
    .flatMap((commit) => {
      const [committed, ...paths] = commit.split("\0");
      const second = Number(committed);
      if (!(second >= from)) return [];
      // The commit was made somewhere in its second, and what it holds was written before it.
      return paths.map((path) => ({ path: path.replace(/^\n/u, ""), at: second * 1_000 + 999 }));
    })
    .filter(({ path }) => path !== "");
}

/** When the file last changed, also when its writer kept an older write time; null when it is gone. */
async function touchedAt(executionRoot: string, path: string): Promise<number | null> {
  const stats = await lstat(resolve(executionRoot, path)).catch(() => null);
  return stats === null ? null : Math.max(stats.mtimeMs, stats.ctimeMs);
}

export interface CheckoutLook {
  /** What a commit could take: every path that differs from the last one, or null when unknown. */
  changed: string[] | null;
  /**
   * What was written since the time asked for, committed or not, or null when unknown. A file
   * committed and then changed again is there once for each.
   */
  written: WrittenFile[] | null;
}

/**
 * Looks at the checkout once. `written` names the changed files touched at `since` or later and
 * the files committed since; a deleted file has no time and counts only once committed. Without a
 * `since` nothing is asked, so it is empty.
 */
export async function lookAtCheckout(
  executionRoot: string,
  since: Date | null,
): Promise<CheckoutLook> {
  const [changed, committed] = await Promise.all([
    changedCheckoutPaths(executionRoot),
    since === null ? [] : pathsCommittedSince(executionRoot, since).catch(() => null),
  ]);
  if (since === null) return { changed, written: [] };
  if (changed === null || committed === null) return { changed, written: null };
  const uncommitted = await Promise.all(
    changed.map(async (path) => ({ path, at: await touchedAt(executionRoot, path) })),
  );
  const earlier = await Promise.all(
    committed.map(async ({ path, at }) => ({
      path,
      at: Math.min(at, (await touchedAt(executionRoot, path)) ?? at),
    })),
  );
  const touched = uncommitted.filter(
    (file): file is WrittenFile => file.at !== null && file.at >= since.getTime(),
  );
  return { changed, written: [...touched, ...earlier] };
}
