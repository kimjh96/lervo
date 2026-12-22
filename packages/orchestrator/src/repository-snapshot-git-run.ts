// Runs one Git command for a snapshot within a time limit, without losing an answer Git already
// gave (pli_8c095bd7).
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

const execute = promisify(execFile);

export interface SnapshotGitRun {
  limitMs: number;
  maxBuffer: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

/**
 * Git's stdout, or the `execFile` rejection, with `killed` true when the limit stopped it. A
 * deadline that has already passed stops Git at once: a limit of 0 would mean no limit.
 */
export async function runSnapshotGit(args: string[], run: SnapshotGitRun): Promise<string> {
  const { stdout } = await execute("git", args, {
    timeout: Math.max(1, run.limitMs),
    maxBuffer: run.maxBuffer,
    ...(run.signal === undefined ? {} : { signal: run.signal }),
    ...(run.env === undefined ? {} : { env: run.env }),
  });
  return stdout;
}
