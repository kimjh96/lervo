// The files a session's work touches (ADR-0726 decision 2): its checkout's commits that `main`
// lacks, and what it has not committed yet. Session start ranks the agent's lessons on these files
// first. A Git read that fails, or a checkout with no `main`, gives none, never an error. Paths are
// read NUL-separated, so a name with spaces or non-ASCII letters arrives as it is, never quoted, and
// each untracked file is listed, not only its new directory (Bora, #1241).
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

const run = promisify(execFile);
/** At most this many paths rank lessons; a larger change still ranks by its first files. */
const MAXIMUM_WORK_PATHS = 200;

/**
 * The paths of `git status --porcelain -z`. A rename or copy, in the index (`R `) or in the work
 * tree (` R`, after `git add -N`), is followed by its source, which is skipped (Bora, #1241).
 */
export function porcelainPaths(output: string): string[] {
  const records = output.split("\0");
  const paths: string[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    if (record.length < 4) continue;
    paths.push(record.slice(3));
    if (/[RC]/u.test(record.slice(0, 2))) index += 1;
  }
  return paths;
}

export async function sessionWorkPaths(worktree: string): Promise<string[]> {
  const git = (args: string[]) =>
    run("git", args, { cwd: worktree, timeout: 1_000, maxBuffer: 1024 * 1024 }).then(
      ({ stdout }) => stdout,
      () => "",
    );
  const [committed, pending] = await Promise.all([
    git(["diff", "--name-only", "-z", "origin/main...HEAD"]),
    git(["status", "--porcelain", "-z", "--untracked-files=all"]),
  ]);
  const paths = [...committed.split("\0"), ...porcelainPaths(pending)].filter(
    (path) => path !== "",
  );
  return [...new Set(paths)].slice(0, MAXIMUM_WORK_PATHS);
}
