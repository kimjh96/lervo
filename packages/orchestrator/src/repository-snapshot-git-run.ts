// Runs one Git command for a snapshot within a time limit, without losing an answer Git already
// gave (pli_8c095bd7).
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** How long a stopped Git may take to end and close its output before the output is cut. */
const STOPPED_GIT_CLOSE_MS = 1_000;

export interface SnapshotGitRun {
  limitMs: number;
  maxBuffer: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

/**
 * Git's stdout, or the `execFile` rejection, with `killed` true when the limit stopped it.
 *
 * `execFile`'s own `timeout` closes the output before it stops the process. When this process
 * was blocked past the limit, that timer runs before the output is read, so a Git that had
 * already answered and exited 0 came back as a success with empty output. Here the limit only
 * stops Git: an answer already written is still read, and output that had to be cut is never
 * returned as an answer.
 */
export async function runSnapshotGit(args: string[], run: SnapshotGitRun): Promise<string> {
  const answer = execute("git", args, {
    maxBuffer: run.maxBuffer,
    ...(run.signal === undefined ? {} : { signal: run.signal }),
    ...(run.env === undefined ? {} : { env: run.env }),
  });
  const { child } = answer;
  let cut = false;
  let closing: NodeJS.Timeout | undefined;
  const limit = setTimeout(() => {
    child.kill();
    // A process Git started can keep the output open after Git itself ended.
    closing = setTimeout(() => {
      cut = true;
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, STOPPED_GIT_CLOSE_MS);
  }, run.limitMs);
  try {
    const { stdout } = await answer;
    if (cut) throw Object.assign(new Error("Git output was cut at its limit"), { killed: true });
    return stdout;
  } finally {
    clearTimeout(limit);
    clearTimeout(closing);
  }
}

/**
 * Whether a run with `LC_ALL=C` was rejected because Git found no repository at the root or above
 * it. Git says the same of a repository whose HEAD it cannot parse.
 */
export function gitFoundNoRepository(error: unknown): boolean {
  const failure = error as { code?: unknown; stderr?: unknown } | null;
  return (
    failure?.code === 128 &&
    typeof failure.stderr === "string" &&
    /^fatal: not a git repository \(or any of the parent directories\): \.git\r?\n?$/u.test(
      failure.stderr,
    )
  );
}
