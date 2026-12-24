// What a commit has staged, read once for every check the commit gate runs. Each Git process costs
// the gate a fork and an index read inside the hook's two seconds, and the checks ran them one after
// another (pli_a46381fb).
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

const execute = promisify(execFile);
const STAGED_CHANGES_MAX_BUFFER = 8 * 1024 * 1024;

export interface StagedChange {
  /** Git's one-letter status: `A` added, `M` changed, `D` deleted, `T` type changed, `U` unmerged. */
  readonly status: string;
  /** Relative to the Git top level, wherever the commit was started. */
  readonly path: string;
}

/** Every staged change, a rename as its deletion and addition; Git that cannot list them throws. */
export async function readStagedChanges(
  workingDirectory: string,
  environment: NodeJS.ProcessEnv,
): Promise<StagedChange[]> {
  const { stdout } = await execute(
    "git",
    [
      ...["-C", workingDirectory, "diff", "--cached", "--name-status", "-z", "--no-renames"],
      // `diff.relative` would hide what a commit started in a folder stages elsewhere.
      "--no-relative",
    ],
    { env: environment, maxBuffer: STAGED_CHANGES_MAX_BUFFER },
  );
  const fields = stdout.split("\0");
  const changes: StagedChange[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2)
    changes.push({ status: fields[index]!, path: fields[index + 1]! });
  return changes;
}
