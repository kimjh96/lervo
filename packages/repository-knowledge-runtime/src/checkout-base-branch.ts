import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { baseBranchCommits } from "./base-branch-commits.js";

const execute = promisify(execFile);

/** How long each Git command may take, in milliseconds; without it, no limit. */
interface GitLimit {
  readonly timeout?: number;
}

async function git(root: string, args: string[], limit: GitLimit = {}): Promise<string | null> {
  try {
    return (
      await execute("git", ["-C", root, ...args], { maxBuffer: 64 * 1024, ...limit })
    ).stdout.trim();
  } catch {
    return null;
  }
}

/**
 * The branch Lervo's own repository effects land on: the remote's default branch as the clone
 * recorded it (`refs/remotes/origin/HEAD`), else a local `main` or `master`. Null when none is
 * known, as in a repository that never had a remote and uses another name.
 */
export async function repositoryBaseBranch(
  root: string,
  limit: GitLimit = {},
): Promise<string | null> {
  const remote = await git(
    root,
    ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    limit,
  );
  // A dangling `origin/HEAD`, left by a pruned or renamed default branch, names no base.
  if (
    remote !== null &&
    remote.startsWith("origin/") &&
    (await git(root, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}`], limit)) !==
      null
  )
    return remote.slice("origin/".length);
  for (const name of ["main", "master"])
    if (
      (await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], limit)) !== null
    )
      return name;
  return null;
}

/** Where Lervo reads a base branch from, and whether that is the checkout's own copy. */
export interface BaseBranchRef {
  readonly ref: string;
  /** The local branch holds commits the remote's lacks: the owner works there without pushing. */
  readonly local: boolean;
}

/**
 * The ref Lervo reads `branch` from: the remote's copy as the last fetch saw it, unless the local
 * branch holds commits the remote's lacks. Then the owner's own history is the base, also when the
 * remote holds commits the local branch lacks, because what was never pushed is what the owner
 * works on (pli_b0304b57). Null when neither exists.
 */
export async function baseBranchRef(
  root: string,
  branch: string,
  remote = "origin",
): Promise<BaseBranchRef | null> {
  const local = `refs/heads/${branch}`;
  const tracked = `refs/remotes/${remote}/${branch}`;
  const names = async (ref: string) =>
    (await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) !== null;
  const [hasLocal, hasRemote] = await Promise.all([names(local), names(tracked)]);
  if (!hasRemote) return hasLocal ? { ref: local, local: true } : null;
  if (!hasLocal) return { ref: tracked, local: false };
  const ahead = await git(root, ["rev-list", "--count", `${tracked}..${local}`]);
  return ahead !== null && Number(ahead) > 0
    ? { ref: local, local: true }
    : { ref: tracked, local: false };
}

/** The checked-out branch, null when `HEAD` is detached, and the base branch, null when unknown. */
interface BranchPosition {
  readonly branch: string | null;
  readonly base: string | null;
  /** With no known base, the checked-out branch is the only line of work. */
  readonly onBaseBranch: boolean;
}

async function branchPosition(root: string, limit: GitLimit = {}): Promise<BranchPosition> {
  const [branch, base] = await Promise.all([
    git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], limit),
    repositoryBaseBranch(root, limit),
  ]);
  return { branch, base, onBaseBranch: branch !== null && (base === null || branch === base) };
}

/**
 * The base branch of a checkout that is on another branch or on a detached `HEAD`; null when the
 * checkout is on its base branch, whatever commits that holds, or when no base is known. A Git
 * command past `limit` answers nothing, so a caller with a deadline checks it afterwards.
 */
export async function baseBranchElsewhere(
  root: string,
  limit: GitLimit = {},
): Promise<string | null> {
  const position = await branchPosition(root, limit);
  return position.onBaseBranch ? null : position.base;
}

/**
 * ADR-0610: whether Lervo may write and commit its own effect in this checkout now. Only the base
 * branch qualifies, so an owner working on a feature branch or a detached HEAD never finds Lervo's
 * bytes or commits in that work; the effect waits as Lervo debt and lands once the checkout is on
 * the base branch again. With no known base, the checked-out branch is the only line of work. A
 * directory outside Git, or a repository whose HEAD has no commit yet, has no branch work to
 * protect, so it qualifies; `repositoryCommittable` then tells whether an effect can be committed.
 *
 * ADR-0704: with a remote copy of the base, the base branch qualifies only while it holds nothing
 * but that copy and Lervo's own commits. A commit of the owner's there, or one Git cannot read,
 * holds Lervo's effects (`otherCommits`) until the remote holds its change.
 */
export async function checkoutOnBaseBranch(
  root: string,
): Promise<
  | { onBase: true }
  | { onBase: false; branch: string | null; base: string | null; otherCommits?: number }
> {
  if (!(await repositoryCommittable(root))) return { onBase: true };
  const { branch, base, onBaseBranch } = await branchPosition(root);
  if (!onBaseBranch) return { onBase: false, branch, base };
  const other = base === null ? 0 : await otherBaseCommits(root, base);
  return other === 0 ? { onBase: true } : { onBase: false, branch, base, otherCommits: other };
}

/**
 * Why Lervo may not write or commit in this checkout now, or null when it may: off the base branch
 * (ADR-0610), or on a base branch that holds the owner's own commits (ADR-0704).
 */
export async function checkoutBaseHold(
  root: string,
): Promise<"not_on_base" | "base_has_other_commits" | null> {
  const base = await checkoutOnBaseBranch(root);
  if (base.onBase) return null;
  return base.otherCommits === undefined ? "not_on_base" : "base_has_other_commits";
}

/** ADR-0704: how many commits of the base branch are neither Lervo's nor on its remote copy. */
async function otherBaseCommits(root: string, base: string): Promise<number> {
  const remote = `refs/remotes/origin/${base}`;
  if ((await git(root, ["rev-parse", "--verify", "--quiet", `${remote}^{commit}`])) === null)
    return 0;
  // An unread branch might hold the owner's work, so it holds the effect like one that does.
  return baseBranchCommits(root, remote, `refs/heads/${base}`).then(
    (commits) => commits.other.length,
    () => 1,
  );
}

/** Whether the root is a Git work tree whose HEAD names a commit, so an effect can be committed. */
export async function repositoryCommittable(root: string): Promise<boolean> {
  return (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])) !== null;
}

/**
 * The paths a commit would carry: tracked ones and untracked ones Git does not ignore. An ignored
 * path is host-local, such as a provider's local hook file, so writing it leaves no change in Git.
 */
export async function gitVisiblePaths(root: string, paths: readonly string[]): Promise<string[]> {
  if (paths.length === 0 || !(await repositoryCommittable(root))) return [];
  const ignored = await new Promise<Set<string>>((resolveIgnored) => {
    const child = execFile(
      "git",
      ["-C", root, "check-ignore", "-z", "--stdin"],
      { maxBuffer: 1024 * 1024 },
      (_error, stdout) =>
        resolveIgnored(
          new Set(
            String(stdout)
              .split("\0")
              .filter((path) => path !== ""),
          ),
        ),
    );
    // Git that exits before reading every path reports only some ignored paths. A failed check
    // above already keeps every path visible, so a cut-short one errs the same way.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(`${paths.join("\0")}\0`);
  });
  return paths.filter((path) => !ignored.has(path));
}
