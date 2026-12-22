// The files a checkout shows as changed (ADR-0886): what a command wrote is read from the work
// tree after it ran, never guessed from the program it ran. A read that fails is null, never an
// empty list, so a caller cannot take an unfinished look for one that found nothing.
import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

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

/** Whether a merge waits for its commit; a Git that cannot say rejects. */
async function merging(executionRoot: string): Promise<boolean> {
  try {
    await git(executionRoot, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
}

/**
 * The repository-relative paths that differ from the last commit, untracked files included and
 * ignored ones not, or null when Git could not say in time. While a merge waits for its commit,
 * a file that is as the merged branch has it is that branch's work and is left out.
 */
export async function changedCheckoutPaths(executionRoot: string): Promise<string[] | null> {
  try {
    const status = await git(executionRoot, [
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=all",
    ]);
    const paths = porcelainPaths(status);
    if (paths.length === 0 || !(await merging(executionRoot))) return paths;
    const [differing, untracked] = await Promise.all([
      git(executionRoot, ["diff", "--name-only", "-z", "MERGE_HEAD"]),
      git(executionRoot, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    const own = new Set([...differing.split("\0"), ...untracked.split("\0")]);
    return paths.filter((path) => own.has(path));
  } catch {
    return null;
  }
}

/** Those of `paths` last written at `since` or later; a deleted one has no time and is left out. */
export async function pathsWrittenSince(
  executionRoot: string,
  paths: readonly string[],
  since: Date,
): Promise<string[]> {
  const written = await Promise.all(
    paths.map(async (path) => {
      const stats = await lstat(resolve(executionRoot, path)).catch(() => null);
      return stats !== null && stats.mtimeMs >= since.getTime();
    }),
  );
  return paths.filter((_, index) => written[index]);
}
