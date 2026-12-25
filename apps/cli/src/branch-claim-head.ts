// Where `HEAD` stands when a push runs (Lervo ADE coordination, "Branch claims"): the worktree's
// `HEAD` now, then each switch an earlier statement of the same command makes there. Git answers
// every question; nothing is switched.
import type { HostedBranchTarget, HostedHeadMove } from "@lervo/adapter-contract";

/** One plumbing call's output, or null when Git refuses it. */
export type Git = (arguments_: readonly string[]) => Promise<string | null>;

/** `HEAD` as a push finds it. */
export interface PushHead {
  /** The branch checked out, null when detached, or undefined when Lervo cannot read which. */
  readonly branch: string | null | undefined;
  /**
   * The commit it names. Where the command alone does not tell, it is the worktree's commit now,
   * which its reflog holds: a push is then judged to drop every commit the worktree never had.
   */
  readonly commit: string | null;
}

/** `HEAD` or `@` at the start of a revision, as in `HEAD~1`; `@{-1}` names another ref. */
const HEAD_REVISION = /^(?:HEAD|@)(?=$|[~^])/u;

export const namesHead = (revision: string) => HEAD_REVISION.test(revision);

/** The commit `revision` names once `HEAD` stands at `head`, or null when Git finds none. */
export function commitAt(git: Git, head: PushHead, revision: string): Promise<string | null> {
  if (namesHead(revision) && head.commit === null) return Promise.resolve(null);
  const from = revision.replace(HEAD_REVISION, head.commit ?? "HEAD");
  return git(["rev-parse", "--verify", "--quiet", `${from}^{commit}`]);
}

/** The commit of the one remote-tracking branch called `name`, which a switch would branch from. */
async function remoteOnlyCommit(git: Git, name: string): Promise<string | null> {
  const found = await git(["for-each-ref", "--format=%(objectname)", `refs/remotes/*/${name}`]);
  const commits = (found ?? "").split("\n").filter(Boolean);
  return commits.length === 1 ? commits[0]! : null;
}

/** `HEAD` after `git checkout <word>`, or null when the word is a path, which moves nothing. */
async function checkedOut(git: Git, head: PushHead, word: string): Promise<PushHead | null> {
  if (word === "HEAD" || word === "@") return null;
  const local = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${word}^{commit}`]);
  if (local !== null) return { branch: word, commit: local };
  const commit = await commitAt(git, head, word);
  if (commit !== null) return { branch: null, commit };
  const remote = await remoteOnlyCommit(git, word);
  if (remote !== null) return { branch: word, commit: remote };
  if ((await git(["ls-files", "--error-unmatch", "--", word])) !== null) return null;
  // Git knows no such name yet: an earlier statement creates or fetches it, or the checkout fails.
  return { branch: word, commit: head.commit };
}

/** The branch and commit `git switch -` returns to when the command itself has not switched yet. */
async function before(git: Git, now: PushHead): Promise<PushHead> {
  const full = await git(["rev-parse", "--symbolic-full-name", "@{-1}"]);
  const commit = await commitAt(git, now, "@{-1}");
  if (commit === null) return now;
  return {
    branch: full?.startsWith("refs/heads/") ? full.slice("refs/heads/".length) : null,
    commit,
  };
}

/** `HEAD` after `move`, or null when it moves nothing. */
async function moved(
  git: Git,
  head: PushHead,
  move: HostedHeadMove,
  previous: PushHead | null,
): Promise<PushHead | null> {
  switch (move.kind) {
    case "unread":
      return { branch: undefined, commit: head.commit };
    case "previous":
      return previous ?? (await before(git, head));
    case "start":
      return checkedOut(git, head, move.start);
    case "detached":
    case "branch": {
      const commit =
        move.start === null
          ? null
          : ((await commitAt(git, head, move.start)) ?? (await remoteOnlyCommit(git, move.start)));
      return {
        branch: move.kind === "branch" ? move.name : null,
        commit: commit ?? head.commit,
      };
    }
  }
}

/**
 * `HEAD` when `target`'s push runs. A switch in another worktree changes nothing here; one in a
 * directory Lervo cannot read may be this worktree, so the branch is then unread.
 */
export async function headAtPush(
  gitIn: (directory: string) => Git,
  target: HostedBranchTarget,
): Promise<PushHead> {
  const git = gitIn(target.directory);
  let head: PushHead = {
    branch: await git(["symbolic-ref", "--quiet", "--short", "HEAD"]),
    commit: await git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]),
  };
  const moves = target.headMoves ?? [];
  if (moves.length === 0) return head;
  const worktreeOf = (directory: string) => gitIn(directory)(["rev-parse", "--show-toplevel"]);
  const worktree = await worktreeOf(target.directory);
  let previous: PushHead | null = null;
  for (const move of moves) {
    if (move.directory !== null && (await worktreeOf(move.directory)) !== worktree) continue;
    const next: PushHead | null =
      move.directory === null
        ? { branch: undefined, commit: head.commit }
        : await moved(gitIn(move.directory), head, move, previous);
    if (next === null) continue;
    previous = head;
    head = next;
  }
  return head;
}
