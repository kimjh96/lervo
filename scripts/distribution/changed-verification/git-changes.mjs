import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const VERIFICATION_BASE_REF = "refs/worktree/lervo/verification-base";
const MAX_CHANGED_PATHS = 4096;
const MAX_GIT_OUTPUT_BYTES = 1024 * 1024;

function parseNullTerminatedPaths(output) {
  if (output.length === 0) return [];
  return output.split("\0").filter((path) => path.length > 0);
}

async function gitPaths(repositoryRoot, arguments_) {
  const result = await execFile("git", arguments_, {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
  });
  return parseNullTerminatedPaths(result.stdout);
}

/**
 * The commit Lervo recorded when it made this checkout or moved it, or null when it recorded none.
 * `packages/repository-knowledge-runtime/src/verification-base.ts` writes the ref. Git keeps a
 * `refs/worktree/` ref for one worktree only and removes it with that worktree.
 */
async function recordedBase(repositoryRoot) {
  const { stdout } = await execFile(
    "git",
    ["for-each-ref", "--format=%(objectname)", VERIFICATION_BASE_REF],
    { cwd: repositoryRoot, encoding: "utf8" },
  );
  return stdout.trim() || null;
}

/**
 * What changed in a checkout, and the recorded commit it was measured from. Without a recorded
 * commit the paths are what is not committed yet, and commits made since the checkout's start are
 * unknown: a reader that would skip work must not read an empty list as no change.
 */
export async function observeRepositoryChange(repositoryRoot) {
  let base;
  let trackedPaths;
  let untrackedPaths;
  try {
    base = await recordedBase(repositoryRoot);
    [trackedPaths, untrackedPaths] = await Promise.all([
      gitPaths(repositoryRoot, ["diff", "--name-only", "--no-renames", "-z", base ?? "HEAD"]),
      gitPaths(repositoryRoot, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
  } catch (error) {
    throw new Error("Changed repository paths could not be observed from Git.", { cause: error });
  }

  const paths = [...new Set([...trackedPaths, ...untrackedPaths])].sort();
  if (paths.length > MAX_CHANGED_PATHS)
    throw new Error(`Changed repository path count exceeds ${MAX_CHANGED_PATHS}.`);
  return { base, paths };
}

export async function collectChangedRepositoryPaths(repositoryRoot) {
  return (await observeRepositoryChange(repositoryRoot)).paths;
}
