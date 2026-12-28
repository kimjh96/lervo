// The files a checkout shows as changed (ADR-0886): what a command wrote is read from the work
// tree after it ran, never guessed from the program it ran. A read that fails is null, never an
// empty list, so a caller cannot take an unfinished look for one that found nothing.
import { lstat, open } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import { readWithKeptIndex, type KeptIndexRead } from "./checkout-kept-index.js";
import { gitDirectory } from "./git-directory-markers.js";
import { porcelainPaths } from "./session-work-paths.js";

const run = promisify(execFile);
/** How long one Git read of a look may take before the look counts as failed. */
const LOOK_TIMEOUT_MS = 1_000;
const MAXIMUM_LOOK_BYTES = 8 * 1024 * 1024;

const runGit = async (
  executionRoot: string,
  args: readonly string[],
  indexFile?: string,
): Promise<string> =>
  (
    await run("git", args, {
      cwd: executionRoot,
      timeout: LOOK_TIMEOUT_MS,
      maxBuffer: MAXIMUM_LOOK_BYTES,
      ...(indexFile === undefined ? {} : { env: { ...process.env, GIT_INDEX_FILE: indexFile } }),
    })
  ).stdout;

const git = (executionRoot: string, args: readonly string[]) =>
  runGit(executionRoot, ["--no-optional-locks", ...args]);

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

const STATUS = ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"] as const;

/** How `ls-files --stage` starts the entry of a submodule. */
const SUBMODULE_ENTRY = /(?:^|\0)160000 /u;

/** Whether the index names a submodule; one that could not be read may. */
const mayHoldSubmodules = (executionRoot: string, indexFile: string): Promise<boolean> =>
  runGit(executionRoot, ["--no-optional-locks", "ls-files", "--stage", "-z"], indexFile).then(
    (entries) => SUBMODULE_ENTRY.test(entries),
    () => true,
  );

/**
 * Git's status with a copy of the index. The read that fills the copy looks into no submodule, since
 * Git would write their indexes too; where there are any, a second read over the filled copy, which
 * writes nothing, names their changes. `dirty` still names a submodule that left the index or moved
 * in it, as Git's own comparison with the last commit does; `all` would hide that.
 */
async function statusWithCopy(
  executionRoot: string,
  { indexFile, settings, fills }: KeptIndexRead,
): Promise<string> {
  const readOnly = () =>
    runGit(executionRoot, ["--no-optional-locks", ...settings, ...STATUS], indexFile);
  if (!fills) return readOnly();
  const [shown, submodules] = await Promise.all([
    runGit(executionRoot, [...settings, ...STATUS, "--ignore-submodules=dirty"], indexFile),
    mayHoldSubmodules(executionRoot, indexFile),
  ]);
  return submodules ? readOnly() : shown;
}

/** Git's status of the checkout, read with Lervo's copy of its index when there can be one. */
async function status(executionRoot: string, directory: string | null): Promise<string> {
  const kept =
    directory === null
      ? null
      : await readWithKeptIndex(directory, (index) => statusWithCopy(executionRoot, index));
  return kept ?? git(executionRoot, STATUS);
}

/**
 * The repository-relative paths that differ from the last commit, untracked files included and
 * ignored ones not, or null when Git could not say in time. A renamed file has both its names.
 * While a merge waits for its commit, a file that is as the merged branch has it is that
 * branch's work and is left out.
 */
async function changedCheckoutPaths(
  executionRoot: string,
  directory: string | null,
): Promise<string[] | null> {
  try {
    const [shown, merging] = await Promise.all([
      status(executionRoot, directory),
      named(executionRoot, "MERGE_HEAD"),
    ]);
    const paths = porcelainPaths(shown);
    if (paths.length === 0 || !merging) return paths;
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

/** How much of the end of the log of where HEAD has been is read before Git is asked. */
const HEAD_LOG_TAIL_BYTES = 16 * 1024;
const HEAD_LOG_LINE = /^[0-9a-f]+ [0-9a-f]+ [^\t]*> (\d+) [+-]\d{4}(?:\t|$)/u;

/**
 * Whether HEAD may have moved at `from` or later, in whole seconds: false only when the end of its
 * log could be read and every move there is older. Git keeps each line's time from the same clock
 * as the commit it names, so without such a move no commit was made here since.
 */
async function headMayHaveMoved(directory: string | null, from: number): Promise<boolean> {
  if (directory === null) return true;
  const log = await open(resolve(directory, "logs", "HEAD")).catch(() => null);
  if (log === null) return true;
  try {
    const { size } = await log.stat();
    const start = Math.max(0, size - HEAD_LOG_TAIL_BYTES);
    const { buffer, bytesRead } = await log.read(
      Buffer.alloc(size - start),
      0,
      size - start,
      start,
    );
    const lines = buffer.toString("utf8", 0, bytesRead).split("\n");
    // A line still being written, or none at all, says nothing about the last move.
    if (lines.pop() !== "") return true;
    const whole = start === 0 ? lines : lines.slice(1);
    return (
      whole.length === 0 ||
      whole.some((line) => !(Number(HEAD_LOG_LINE.exec(line)?.[1] ?? Number.NaN) < from))
    );
  } catch {
    return true;
  } finally {
    await log.close();
  }
}

/**
 * The files of the commits made in this checkout at `since` or later, deleted files included. They
 * are read from the log of where HEAD has been, so a commit is seen after its branch is left too.
 * A commit HEAD only moved to, such as a pulled one, is older and left out; a merge names only the
 * files it has as neither side did. A checkout with commits but no such log rejects.
 */
async function pathsCommittedSince(
  executionRoot: string,
  directory: string | null,
  since: Date,
): Promise<WrittenFile[]> {
  // Git keeps whole seconds.
  const from = Math.floor(since.getTime() / 1_000);
  if (!(await headMayHaveMoved(directory, from))) return [];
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
  const directory = await gitDirectory(executionRoot);
  const [changed, committed] = await Promise.all([
    changedCheckoutPaths(executionRoot, directory),
    since === null ? [] : pathsCommittedSince(executionRoot, directory, since).catch(() => null),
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
