import { execFile as execFileCallback } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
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
 * The commit a change is measured from. A linked worktree starts at the commit it was provisioned
 * from, the first entry of its own HEAD log: canonical integration commits its drafts before it
 * verifies them, so a comparison with HEAD would see no change at all. The primary checkout's
 * commits are the repository's own history, and only what is not committed there is the change.
 */
async function changeBase(repositoryRoot) {
  const { stdout } = await execFile(
    "git",
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-dir",
      "--git-common-dir",
      "--git-path",
      "logs/HEAD",
    ],
    { cwd: repositoryRoot, encoding: "utf8" },
  );
  const [gitDirectory, commonDirectory, headLog] = stdout.trimEnd().split("\n");
  if (gitDirectory === commonDirectory) return "HEAD";
  const provisioned = /^[0-9a-f]+ ([0-9a-f]{40,64}) /u.exec(await readFile(headLog, "utf8"));
  if (provisioned === null) throw new Error("The worktree's HEAD log names no first commit.");
  return provisioned[1];
}

export async function collectChangedRepositoryPaths(repositoryRoot) {
  let trackedPaths;
  let untrackedPaths;
  try {
    const base = await changeBase(repositoryRoot);
    [trackedPaths, untrackedPaths] = await Promise.all([
      gitPaths(repositoryRoot, ["diff", "--name-only", "--no-renames", "-z", base]),
      gitPaths(repositoryRoot, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
  } catch (error) {
    throw new Error("Changed repository paths could not be observed from Git.", { cause: error });
  }

  const paths = [...new Set([...trackedPaths, ...untrackedPaths])].sort();
  if (paths.length > MAX_CHANGED_PATHS)
    throw new Error(`Changed repository path count exceeds ${MAX_CHANGED_PATHS}.`);
  return paths;
}
