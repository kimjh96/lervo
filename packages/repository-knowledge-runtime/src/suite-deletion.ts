// ADR-0758: whether the owner removed a delegation-bound suite, read from Git history alone.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

async function git(root: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...args], {
    maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1" },
  });
  return stdout;
}

/**
 * The commit reachable from `HEAD` that deleted the suite's file, when `HEAD`'s tree no longer
 * holds it. Null when the file is in `HEAD`, was never committed there, or Git cannot answer.
 * Only such a commit proves the owner removed the suite; a suite this checkout merely lacks, as
 * on another branch or never committed, is not one (ADR-0477).
 */
export async function suiteDeletionCommit(root: string, suiteId: string): Promise<string | null> {
  const path = `.lervo/verifications/${suiteId}.yaml`;
  try {
    // `ls-tree` prints the entry when `HEAD` holds the path, and nothing when it does not.
    if ((await git(root, ["ls-tree", "--name-only", "HEAD", "--", path])).trim() !== "")
      return null;
    const commit = (
      await git(root, ["log", "-1", "--format=%H", "--diff-filter=D", "HEAD", "--", path])
    ).trim();
    return /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u.test(commit) ? commit : null;
  } catch {
    return null;
  }
}
