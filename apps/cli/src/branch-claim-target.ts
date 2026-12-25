// What branch a `git push` or a detached switch names (Lervo ADE coordination, "Branch claims"):
// the adapter's words resolved with Git plumbing in the statement's directory, never by running
// the push itself or reaching a remote.
import { readdir } from "node:fs/promises";

import type { HostedBranchTarget } from "@lervo/adapter-contract";

import { commitAt, headAtPush, namesHead, type Git, type PushHead } from "./branch-claim-head.js";
import { runGit } from "./workspace-base-git.js";

/** A branch on a remote that a call writes or starts work on. */
export interface ClaimedBranch {
  readonly operation: HostedBranchTarget["operation"];
  /** The remote's name, or null for a URL or path that no configured remote has. */
  readonly remote: string | null;
  /** The branch's name on the remote, without `refs/heads/`. */
  readonly branch: string;
  /** For a push, the commit it sends; null for a deletion, a detach, or a source not found yet. */
  readonly sourceCommit: string | null;
  /** The directory Git runs in. */
  readonly directory: string;
  readonly operand: string;
}

/**
 * A target's resolution: the branch it claims, `none` for a call that writes no branch or that
 * Git itself would reject, or `unresolved` for words Lervo cannot read without running them.
 */
export type BranchResolution =
  | { readonly kind: "branch"; readonly claimed: ClaimedBranch }
  | { readonly kind: "none" }
  | { readonly kind: "unresolved"; readonly operand: string };

const NONE: BranchResolution = { kind: "none" };

function gitIn(directory: string, signal?: AbortSignal): Git {
  return (arguments_) => {
    signal?.throwIfAborted();
    return runGit(directory, arguments_).catch(() => null);
  };
}

const HEADS = "refs/heads/";
/** The short form Git completes to {@link HEADS} when the remote has that branch. */
const SHORT_HEADS = "heads/";

/**
 * A destination's branch name, or null for a ref outside `refs/heads/`, such as a tag. Git sends
 * `heads/<name>` to the remote's branch `<name>`. Where the remote has none it writes a branch
 * called `heads/<name>`, which is still read as `<name>` because no remote is asked.
 */
function branchName(destination: string): string | null {
  if (destination === "") return null;
  if (destination.startsWith(HEADS)) return destination.slice(HEADS.length) || null;
  if (destination.startsWith(SHORT_HEADS)) return destination.slice(SHORT_HEADS.length) || null;
  if (destination.startsWith("refs/") || destination === "HEAD") return null;
  return destination;
}

/** The configured remote a push's repository word names: the name itself, or a remote's URL. */
async function remoteOf(git: Git, word: string | null): Promise<string | null> {
  if (word === null) return null;
  const remotes = ((await git(["remote"])) ?? "").split("\n").filter(Boolean);
  if (remotes.includes(word)) return word;
  const urls = (await git(["config", "--get-regexp", "^remote\\..*\\.url$"])) ?? "";
  for (const line of urls.split("\n")) {
    const [key, url] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
    if (url === word) return key.slice("remote.".length, -".url".length);
  }
  return null;
}

/** A push with no refspec: the current branch to where `git push` sends it. */
async function implicitPush(
  git: Git,
  target: HostedBranchTarget,
  head: PushHead,
): Promise<BranchResolution> {
  const { branch: current, commit: sourceCommit } = head;
  if (current === undefined) return { kind: "unresolved", operand: target.operand };
  // Git refuses a push with no refspec on a detached head, so the call writes no branch.
  if (current === null) return NONE;
  // `%(push)` is the remote-tracking ref of where `git push` sends the branch, under whichever
  // push default applies; `%(push:remoteref)` is filled only for a configured push refspec.
  const push = await git([
    "for-each-ref",
    "--format=%(push:remotename)%00%(push)",
    `${HEADS}${current}`,
  ]);
  const [pushRemote = "", tracking = ""] = (push ?? "").split("\0");
  const namespace = `refs/remotes/${pushRemote}/`;
  const pushRef =
    pushRemote !== "" && tracking.startsWith(namespace)
      ? `${HEADS}${tracking.slice(namespace.length)}`
      : "";
  const named = await remoteOf(git, target.remote);
  // A remote other than the branch's push remote receives the branch under its own name.
  if (target.remote !== null && named !== pushRemote)
    return branch(target, named, current, sourceCommit);
  const name = branchName(pushRef);
  if (name !== null) return branch(target, pushRemote || null, name, sourceCommit);
  // `%(push)` is empty where Git may still push the branch under its own name: with
  // `push.autoSetupRemote` and no upstream, or a fetch refspec that does not cover the branch,
  // as in a single-branch clone. Claiming a push Git then refuses costs nothing.
  const remote = pushRemote || (await defaultRemote(git));
  return remote === null ? NONE : branch(target, remote, current, sourceCommit);
}

/** The remote a push with none named goes to when the branch has none: `origin`, if it exists. */
async function defaultRemote(git: Git): Promise<string | null> {
  const remotes = ((await git(["remote"])) ?? "").split("\n").filter(Boolean);
  return remotes.includes("origin") ? "origin" : null;
}

function branch(
  target: HostedBranchTarget,
  remote: string | null,
  name: string,
  sourceCommit: string | null,
): BranchResolution {
  return {
    kind: "branch",
    claimed: {
      operation: target.operation,
      remote,
      branch: name,
      sourceCommit,
      directory: target.directory,
      operand: target.operand,
    },
  };
}

/**
 * Whether an earlier statement may still make the repository a push in `directory` runs in: none
 * is there, or the directory is empty. Git makes a worktree or clone only in a new or empty
 * directory, and until then an empty one inside a worktree answers with the outer repository.
 */
async function repositoryMayBeMade(git: Git, directory: string): Promise<boolean> {
  if ((await git(["rev-parse", "--git-dir"])) === null) return true;
  return (await readdir(directory).catch(() => [])).length === 0;
}

/** A push's branch: its destination, or its source's own name when it names none. */
async function resolvePush(
  target: HostedBranchTarget,
  signal: AbortSignal | undefined,
): Promise<BranchResolution> {
  const git = gitIn(target.directory, signal);
  if (await repositoryMayBeMade(git, target.directory))
    return { kind: "unresolved", operand: target.operand };
  const headNow = () => headAtPush((directory) => gitIn(directory, signal), target);
  if (target.source === null && target.destination === null)
    return implicitPush(git, target, await headNow());
  const remote = await remoteOf(git, target.remote);
  if (target.source === null) {
    const deleted = branchName(target.destination!);
    return deleted === null ? NONE : branch(target, remote, deleted, null);
  }
  const head = namesHead(target.source) ? await headNow() : null;
  const sourceCommit =
    head === null
      ? await git(["rev-parse", "--verify", "--quiet", `${target.source}^{commit}`])
      : await commitAt(git, head, target.source);
  if (target.destination !== null) {
    // The destination is claimed even when Git finds no source: an earlier statement may make it.
    const name = branchName(target.destination);
    return name === null ? NONE : branch(target, remote, name, sourceCommit);
  }
  if (head !== null && (target.source === "HEAD" || target.source === "@")) {
    if (head.branch === undefined) return { kind: "unresolved", operand: target.operand };
    return head.branch === null ? NONE : branch(target, remote, head.branch, sourceCommit);
  }
  if (sourceCommit === null) {
    // Git finds no such source yet: an earlier statement may make the branch of that name. Where
    // it makes a tag, or nothing and Git refuses the push, the claim costs nothing.
    const name = branchName(target.source);
    return name === null ? NONE : branch(target, remote, name, null);
  }
  const full = await git(["rev-parse", "--symbolic-full-name", target.source]);
  if (full === null || !full.startsWith(HEADS)) return NONE;
  return branch(target, remote, full.slice(HEADS.length), sourceCommit);
}

/** A detach's branch: its start point when that is a remote-tracking branch. */
async function resolveDetach(git: Git, target: HostedBranchTarget): Promise<BranchResolution> {
  const full = await git(["rev-parse", "--symbolic-full-name", target.source!]);
  if (full === null || !full.startsWith("refs/remotes/")) return NONE;
  const remotes = ((await git(["remote"])) ?? "").split("\n").filter(Boolean);
  // The longest remote whose namespace holds the ref, since a remote's name may contain `/`.
  const remote = remotes
    .filter((name) => full.startsWith(`refs/remotes/${name}/`))
    .sort((left, right) => right.length - left.length)[0];
  if (remote === undefined) return NONE;
  const name = full.slice(`refs/remotes/${remote}/`.length);
  return name === "HEAD" || name === "" ? NONE : branch(target, remote, name, null);
}

/** Resolves `target` with Git in its directory. Git failing to read a name claims nothing. */
export function resolveBranchTarget(
  target: HostedBranchTarget,
  signal?: AbortSignal,
): Promise<BranchResolution> {
  if (!target.resolvable) return Promise.resolve({ kind: "unresolved", operand: target.operand });
  return target.operation === "push"
    ? resolvePush(target, signal)
    : resolveDetach(gitIn(target.directory, signal), target);
}
