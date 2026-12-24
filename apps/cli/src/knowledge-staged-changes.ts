// What a commit has staged, for the checks the commit gate runs. Each Git process costs the gate a
// fork and an index read inside the hook's two seconds, so the checks list beside each other, never
// one after another (pli_a46381fb).
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

const execute = promisify(execFile);
const STAGED_CHANGES_MAX_BUFFER = 8 * 1024 * 1024;

/**
 * How a Git command reads its pathspecs. A commit hands its own reading to its hooks, and it is
 * about the paths the commit was given, never about the folder a check lists.
 */
const PATHSPEC_MODE_VARIABLES = [
  "GIT_LITERAL_PATHSPECS",
  "GIT_GLOB_PATHSPECS",
  "GIT_NOGLOB_PATHSPECS",
  "GIT_ICASE_PATHSPECS",
];

export interface StagedChange {
  /** Git's one-letter status: `A` added, `M` changed, `D` deleted, `T` type changed, `U` unmerged. */
  readonly status: string;
  /** Relative to the Git top level, wherever the commit was started. */
  readonly path: string;
}

/**
 * What is left before `until` on the `performance.now()` clock, as a limit `execFile` takes: a whole
 * number, and at least one, since zero would be no limit.
 */
export function millisecondsUntil(until: number): number {
  return Math.max(1, Math.floor(until - performance.now()));
}

/**
 * Every staged change, or those in `folder` of the repository, a rename as its deletion and
 * addition. Throws when Git cannot list them, the list is larger than the bound, or `timeoutMs`
 * passes, which also ends Git: a check that must hold whatever else a commit stages lists its own
 * folder.
 */
export async function readStagedChanges(
  workingDirectory: string,
  environment: NodeJS.ProcessEnv,
  timeoutMs: number,
  folder?: string,
): Promise<StagedChange[]> {
  const ownPathspecs = { ...environment };
  for (const variable of PATHSPEC_MODE_VARIABLES) delete ownPathspecs[variable];
  const { stdout } = await execute(
    "git",
    [
      ...["-C", workingDirectory, "diff", "--cached", "--name-status", "-z", "--no-renames"],
      // `diff.relative` would hide what a commit started in a folder stages elsewhere.
      "--no-relative",
      ...(folder === undefined ? [] : ["--", `:(top,literal)${folder}`]),
    ],
    { env: ownPathspecs, timeout: timeoutMs, maxBuffer: STAGED_CHANGES_MAX_BUFFER },
  );
  const fields = stdout.split("\0");
  const changes: StagedChange[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2)
    changes.push({ status: fields[index]!, path: fields[index + 1]! });
  return changes;
}
