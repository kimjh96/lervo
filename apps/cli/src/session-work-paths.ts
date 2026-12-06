// The files a session's work touches (ADR-0726 decision 2): its checkout's commits that `main`
// lacks, and what it has not committed yet. Session start ranks the agent's lessons on these files
// first. A Git read that fails, or a checkout with no `main`, gives none, never an error.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
/** At most this many paths rank lessons; a larger change still ranks by its first files. */
const MAXIMUM_WORK_PATHS = 200;

export async function sessionWorkPaths(worktree: string): Promise<string[]> {
  const git = (args: string[]) =>
    run("git", args, { cwd: worktree, timeout: 1_000, maxBuffer: 1024 * 1024 }).then(
      ({ stdout }) => stdout.split("\n").map((line) => line.trim()),
      () => [] as string[],
    );
  const [committed, pending] = await Promise.all([
    git(["diff", "--name-only", "origin/main...HEAD"]),
    git(["status", "--porcelain"]),
  ]);
  const paths = [
    ...committed,
    ...pending.map((line) => line.slice(3).replace(/^.* -> /u, "")),
  ].filter((path) => path !== "");
  return [...new Set(paths)].slice(0, MAXIMUM_WORK_PATHS);
}
