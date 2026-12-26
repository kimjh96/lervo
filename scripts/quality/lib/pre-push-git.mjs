// The Git questions the pre-push check asks (ADR-0704): which base a pushed branch is compared
// with, what it changed, and whether the worktree holds exactly the pushed commit.
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const ZERO_SHA = /^0+$/u;
/** The remote that holds the default branch, unless a push names another configured one. */
export const MAIN_REMOTE = "origin";

export function gitPort(repositoryRoot) {
  const run = async (args) =>
    (await execFile("git", args, { cwd: repositoryRoot, maxBuffer: 16 * 1024 * 1024 })).stdout;
  const tryRun = (args) =>
    run(args).then(
      (stdout) => stdout.trim(),
      () => null,
    );
  return { run, tryRun };
}

/** The remote's default branch as a remote-tracking ref, such as `refs/remotes/origin/main`. */
async function defaultBranchRef(git, remote) {
  const named = await git.tryRun(["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]);
  return named === null || named === "" ? `refs/remotes/${remote}/main` : named;
}

/**
 * Brings the remote's default branch up to date, so the base is the one CI compares with. A fetch
 * that fails leaves the ref as it was; the push itself then reaches the same remote or fails.
 */
export async function refreshDefaultBranch(git, pushedTo) {
  // Git names a configured remote; a push to a URL or path is compared with `origin`'s branch.
  const remotes = ((await git.tryRun(["remote"])) ?? "").split("\n");
  const remote = remotes.includes(pushedTo) ? pushedTo : MAIN_REMOTE;
  const tracking = await defaultBranchRef(git, remote);
  const branch = tracking.slice(`refs/remotes/${remote}/`.length);
  const fetched = await git.tryRun([
    "fetch",
    "--quiet",
    "--no-tags",
    remote,
    `+refs/heads/${branch}:${tracking}`,
  ]);
  return { remote, tracking, branch, fetched: fetched !== null };
}

/**
 * What a pushed branch is compared with: the remote branch's commit when it pushes onto the
 * default branch itself, otherwise its merge base with the default branch, as a pull request is.
 */
export async function pushBase(git, ref, defaultBranch) {
  if (ref.remoteRef === `refs/heads/${defaultBranch.branch}` && !ZERO_SHA.test(ref.remoteSha)) {
    if ((await git.tryRun(["cat-file", "-e", `${ref.remoteSha}^{commit}`])) !== null)
      return ref.remoteSha;
  }
  return git.tryRun(["merge-base", ref.localSha, defaultBranch.tracking]);
}

/** Every path the branch changed since its base, both sides of a rename included. */
export async function changedPaths(git, base, head) {
  const output = await git.run(["diff", "--name-only", "--no-renames", base, head]);
  return output.split("\n").filter(Boolean);
}

/**
 * Why the worktree cannot stand for the pushed commit, or null when it can: the checks read the
 * worktree's files, so they must be exactly the commit's. The code and count are what the record
 * keeps; the message, which names paths, is only shown.
 */
export async function worktreeMismatch(git, ref) {
  const pushed = await git.tryRun(["rev-parse", "--verify", "--quiet", `${ref.localSha}^{tree}`]);
  const checkedOut = await git.tryRun(["rev-parse", "--verify", "--quiet", "HEAD^{tree}"]);
  if (pushed === null || pushed !== checkedOut)
    return {
      code: "not_checked_out",
      message: `${ref.localRef} is not the checked-out commit. Check it out and push again, so the check reads its files.`,
    };
  const status = await git.run(["status", "--porcelain", "--untracked-files=normal"]);
  const changed = status.split("\n").filter(Boolean);
  if (changed.length === 0) return null;
  const shown = changed.slice(0, 10).map((line) => `  ${line}`);
  if (changed.length > shown.length) shown.push(`  ... and ${changed.length - shown.length} more`);
  return {
    code: "worktree_differs",
    count: changed.length,
    message: `The worktree differs from the pushed commit, so the check could not read it. Commit, remove, or ignore these first:\n${shown.join("\n")}`,
  };
}
