// What a job asks of the Git of its checkout: any command, and whether a commit is there, fetched by
// its name when it was not. The time watch names the changes between two runs with it (ADR-1224).
import { execFileSync } from "node:child_process";

/** Runs Git and answers its text, without the last line break. */
export const gitIn =
  (root) =>
  (args, options = {}) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      // The text of a refusal is read below.
      env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    }).trim();

/** What Git's own "no" exits with when it has no such commit. */
const NO = 1;
/** What GitHub answers a fetch of a commit that it no longer has. */
const GONE = "not our ref";

/** Whether the checkout has `commit`. Every other failure of Git says nothing, so it throws. */
export function commitHere(git, commit) {
  try {
    git(["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
    return true;
  } catch (error) {
    if (error.status === NO) return false;
    throw error;
  }
}

/** Fetches `commit` by its name: `false` when GitHub has it no more. */
function fetchCommit(git, commit) {
  try {
    git(["fetch", "--quiet", "--no-tags", "origin", commit]);
    return true;
  } catch (error) {
    if (String(error.stderr).includes(GONE)) return false;
    throw error;
  }
}

/** Whether `commit` is here, fetched by its name when it was not. */
export const commitFetched = (git, commit) =>
  commitHere(git, commit) || (fetchCommit(git, commit) && commitHere(git, commit));
