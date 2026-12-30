// ADR-0704: the checkout's base branch is a copy of the remote base that Lervo keeps current, plus
// any of Lervo's own commits still on it. After each resident cycle Lervo fetches that one branch
// and moves the local branch by a fast-forward or `reset --keep`, never by a merge, and never past
// a commit of the owner's.
// ADR-0708 retired knowledge publication, so the move no longer reads publication state: the base
// branch and its remote copy come from the checkout, and the record is a private file of its own.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { baseBranchCommits, type LervoBaseCommit } from "./base-branch-commits.js";
import { repositoryBaseBranch } from "./checkout-base-branch.js";
import { KNOWLEDGE_OUTPUT_COMMIT_IDENTITY } from "./knowledge-output-commit.js";
import { LocalBaseGitError, localBaseGit as git } from "./local-base-git.js";
import { clearCutMove } from "./local-base-cut-move.js";
import { moveOverSameContent } from "./local-base-same-content.js";
import {
  readLocalBaseRecord,
  writeLocalBaseRecord,
  type LocalBaseBegunMove,
  type LocalBaseHoldReason,
  type LocalBaseRecord,
} from "./local-base-record.js";

/** The reflog entry of every move, so `git reflog <base>` names the old tip as the undo. */
const REFLOG_ACTION = "lervo: keep the base branch at its remote copy";
const REMOTE = "origin";
/** How long the base branch's fetch may take before the cycle records `fetch_failed`. */
const FETCH_TIMEOUT_MS = 60_000;

export type LocalBaseAlignment =
  /** `pending`: a commit landed during the alignment, so the move waits for the next cycle. */
  | { status: "current" | "pending" | "not_on_base" | "no_remote_base" }
  | {
      status: "moved";
      /** The tip before the move, which `git reset --keep <from>` restores. */
      from: string;
      to: string;
      /** Lervo commits replayed on top of the remote base. */
      replayed: number;
      /** False for a fast-forward; true when the move dropped or replayed commits. */
      rewritten: boolean;
    }
  | { status: "held"; reason: LocalBaseHoldReason; head: string };

/** The base branch when the checkout is on it, or null. */
async function checkedOutBase(root: string): Promise<string | null> {
  const base = await repositoryBaseBranch(root).catch(() => null);
  const branch = (
    await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "")
  ).trim();
  return branch === base ? base : null;
}

const isAncestor = (root: string, commit: string, of: string) =>
  git(root, ["merge-base", "--is-ancestor", commit, of]).then(
    () => true,
    () => false,
  );

/** The commits of `local` whose patch the remote base already holds, by `git cherry`. */
async function upstreamPatches(root: string, remote: string, local: string): Promise<Set<string>> {
  return new Set(
    (await git(root, ["cherry", remote, local]))
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2).trim()),
  );
}

/**
 * Whether a stopped cherry-pick stopped only because the base already holds its change. Git exits
 * 1 for both an empty pick and a conflict; only the unmerged paths tell them apart.
 */
async function emptyPick(worktree: string): Promise<boolean> {
  const unmerged = await git(worktree, ["ls-files", "--unmerged"]).catch(() => "x");
  if (unmerged.trim() !== "") return false;
  return git(worktree, ["diff", "--cached", "--quiet"]).then(
    () => true,
    () => false,
  );
}

/**
 * Replays `commits` onto `remote` in a temporary worktree, each with its own committer date, so the
 * same input yields the same commits. A pick the base already holds is dropped. Returns the new
 * tip, or null when a pick conflicts.
 */
async function replayOnto(
  root: string,
  remote: string,
  commits: readonly LervoBaseCommit[],
): Promise<string | null> {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-base-alignment-"));
  const worktree = resolve(directory, "tree");
  try {
    await git(root, ["worktree", "add", "--quiet", "--detach", worktree, remote]);
    for (const commit of commits) {
      const env = { ...KNOWLEDGE_OUTPUT_COMMIT_IDENTITY, GIT_COMMITTER_DATE: commit.committerDate };
      try {
        await git(worktree, ["cherry-pick", "--allow-empty", commit.sha], { env });
      } catch (error) {
        if (!(error instanceof LocalBaseGitError) || !(await emptyPick(worktree))) {
          await git(worktree, ["cherry-pick", "--abort"]).catch(() => "");
          if (error instanceof LocalBaseGitError && error.exitCode === 1) return null;
          throw error;
        }
        await git(worktree, ["cherry-pick", "--skip"], { env });
      }
    }
    return (await git(worktree, ["rev-parse", "HEAD"])).trim();
  } finally {
    await git(root, ["worktree", "remove", "--force", worktree]).catch(() => "");
    await rm(directory, { recursive: true, force: true });
    await git(root, ["worktree", "prune"]).catch(() => "");
  }
}

/** What an alignment knows of an earlier move, and where it writes down the one it begins. */
export interface LocalBaseMoves {
  /** The move that began and is not known to have ended. */
  begun?: LocalBaseBegunMove;
  /** Called before Git may write a file. */
  begin(move: Omit<LocalBaseBegunMove, "at">): Promise<void>;
  at: string;
}

const UNRECORDED_MOVES = (): LocalBaseMoves => ({
  begin: async () => undefined,
  at: new Date().toISOString(),
});

/**
 * Ends the move `moves.begun` when Git was cut in it, so its files stop looking like edits. Null
 * when there is none, or when an edit stands in its way and the branch is judged as always.
 */
async function endBegunMove(
  root: string,
  head: string,
  moves: LocalBaseMoves,
): Promise<LocalBaseAlignment | null> {
  const { begun } = moves;
  if (begun === undefined) return null;
  const { from, to, replayed, rewritten } = begun;
  if (head === to) return { status: "moved", from, to, replayed, rewritten };
  if (head !== from) return null;
  if ((await clearCutMove(root, begun, moves.at)) === "waits") return { status: "pending" };
  const ended = await move(root, { from, to, replayed, rewritten }, moves);
  return ended.status === "held" ? null : ended;
}

/** Brings the base branch to its remote copy, after ending a move that was cut. */
export async function alignLocalBase(
  root: string,
  moves: LocalBaseMoves = UNRECORDED_MOVES(),
): Promise<LocalBaseAlignment> {
  const onBase = await checkedOutBase(root);
  if (onBase === null) return { status: "not_on_base" };
  const ended = await endBegunMove(root, (await git(root, ["rev-parse", "HEAD"])).trim(), moves);
  // A rewrite is reported by itself, because its notice names one undo.
  if (ended !== null && (ended.status !== "moved" || ended.rewritten)) return ended;
  const aligned = await alignToRemote(root, onBase, moves);
  return ended !== null && aligned.status === "current" ? ended : aligned;
}

/**
 * Brings the checked-out base branch to its remote copy as the last fetch saw it, keeping Lervo's
 * own commits on top. It fast-forwards when the branch holds nothing else. Otherwise the Lervo
 * commits the remote does not hold by patch are replayed onto the remote base, and the branch moves
 * there by `reset --keep`. A commit of the owner's or a merge leaves the branch as it is, and so
 * does a replay conflict or a refused reset. Throws when Git fails. It reads the last fetch only;
 * `alignAndRecordLocalBase` fetches first.
 */
async function alignToRemote(
  root: string,
  base: string,
  moves: LocalBaseMoves,
): Promise<LocalBaseAlignment> {
  const remote = (
    await git(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/remotes/${REMOTE}/${base}^{commit}`,
    ]).catch(() => "")
  ).trim();
  if (remote === "") return { status: "no_remote_base" };
  const head = (await git(root, ["rev-parse", "HEAD"])).trim();
  if (head === remote) return { status: "current" };
  // A fast-forward: the branch holds nothing the remote lacks.
  if (await isAncestor(root, head, remote)) {
    return move(root, { from: head, to: remote, replayed: 0, rewritten: false }, moves);
  }
  const commits = await baseBranchCommits(root, remote, head);
  if (commits.other.length > 0) return { status: "held", reason: "other_commits", head };
  const upstream =
    commits.lervo.length === 0 ? new Set<string>() : await upstreamPatches(root, remote, head);
  const replay = commits.lervo.filter(({ sha }) => !upstream.has(sha));
  if (
    replay.length === commits.lervo.length &&
    commits.landed.length === 0 &&
    (await isAncestor(root, remote, head))
  )
    return { status: "current" };
  const target = replay.length === 0 ? remote : await replayOnto(root, remote, replay);
  if (target === null) return { status: "held", reason: "replay_conflict", head };
  return move(root, { from: head, to: target, replayed: replay.length, rewritten: true }, moves);
}

const headIs = async (root: string, head: string) =>
  (await git(root, ["rev-parse", "HEAD"])).trim() === head;

/** Whether Git did what it was asked; throws when Git was stopped and gave no answer. */
const answered = (running: Promise<string>): Promise<boolean> =>
  running.then(
    () => true,
    (error: unknown) => {
      if (error instanceof LocalBaseGitError && error.exitCode !== null) return false;
      throw error;
    },
  );

/**
 * Moves the checked-out branch from `head` to `target` by `reset --keep`, which refuses instead of
 * touching an uncommitted edit or an untracked file at a path the move changes. A file that already
 * holds what the move would write there does not stop it (ADR-0610). A commit that
 * landed since `head` was read is not part of `target`, so the move waits for the next cycle. Throws
 * when Git was stopped: what it wrote stays, and the begun move says where it was going.
 */
async function move(
  root: string,
  begins: Omit<LocalBaseBegunMove, "at">,
  moves: LocalBaseMoves,
): Promise<LocalBaseAlignment> {
  const { from: head, to: target, replayed, rewritten } = begins;
  if (!(await headIs(root, head))) return { status: "pending" };
  await moves.begin(begins);
  // `reset --keep` takes a file whose time alone changed for an edit, so the index looks again first.
  await answered(git(root, ["update-index", "-q", "--refresh"]));
  const reset = () =>
    answered(
      git(root, ["reset", "--keep", "--quiet", target], {
        env: { GIT_REFLOG_ACTION: REFLOG_ACTION },
      }),
    );
  if ((await reset()) || (await moveOverSameContent(root, head, target, reset)))
    return { status: "moved", from: head, to: target, replayed, rewritten };
  return (await headIs(root, head))
    ? { status: "held", reason: "local_changes", head }
    : { status: "pending" };
}

/**
 * The record after an alignment. The same hold keeps its first head and time, a move or a current
 * branch ends it, and an alignment that failed or ran off the base branch says nothing new, so the
 * previous hold stays. A move that rewrote the branch replaces the last move, so its undo can be
 * shown; a fast-forward needs none. The acknowledgement carries over. `begun` is the move this
 * alignment began: it stays while the branch does, because a refusal and a cut look the same. An
 * earlier one from the same tip stays instead, since a refused move wrote nothing over its files.
 */
export function nextLocalBaseRecord(
  previous: LocalBaseRecord,
  aligned: LocalBaseAlignment | null,
  at: string,
  begun?: LocalBaseBegunMove,
): LocalBaseRecord {
  const open =
    begun === undefined || previous.begunMove?.from === begun.from ? previous.begunMove : begun;
  if (aligned === null || aligned.status === "not_on_base") return previous;
  const localBaseMove =
    aligned.status === "moved" && aligned.rewritten
      ? { from: aligned.from, to: aligned.to, replayed: aligned.replayed, at }
      : previous.localBaseMove;
  return {
    ...(aligned.status !== "held"
      ? {}
      : {
          localBase:
            previous.localBase?.reason === aligned.reason
              ? previous.localBase
              : { reason: aligned.reason, head: aligned.head, since: at },
        }),
    ...(localBaseMove === undefined ? {} : { localBaseMove }),
    ...(previous.acknowledgedMove === undefined
      ? {}
      : { acknowledgedMove: previous.acknowledgedMove }),
    ...(open === undefined || (aligned.status !== "held" && aligned.status !== "pending")
      ? {}
      : { begunMove: open }),
  };
}

/**
 * Fetches only the base branch into its remote-tracking ref, as a workspace start does: an
 * explicit refspec, no tags, no `FETCH_HEAD`, and no Git maintenance in the owner's checkout. Off
 * the base branch, or without an `origin` remote, there is nothing to fetch.
 */
export async function fetchLocalBaseRemote(
  root: string,
): Promise<"fetched" | "failed" | "skipped"> {
  const base = await checkedOutBase(root);
  if (base === null) return "skipped";
  if ((await git(root, ["remote", "get-url", REMOTE]).catch(() => null)) === null) return "skipped";
  return git(
    root,
    [
      "-c",
      "maintenance.auto=false",
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      REMOTE,
      `+refs/heads/${base}:refs/remotes/${REMOTE}/${base}`,
    ],
    { limitMs: FETCH_TIMEOUT_MS },
  ).then(
    () => "fetched" as const,
    () => "failed" as const,
  );
}

/**
 * Fetches the base branch, aligns the local base, and records a changed record at once. A failed
 * fetch is a visible hold, `fetch_failed`, so a branch that stops following its remote says why. A failed alignment changes nothing
 * and is reported to the caller. Returns the record.
 */
export async function alignAndRecordLocalBase(root: string, at: string): Promise<LocalBaseRecord> {
  const previous = await readLocalBaseRecord(root);
  let begun: LocalBaseBegunMove | undefined;
  const moves: LocalBaseMoves = {
    ...(previous.begunMove === undefined ? {} : { begun: previous.begunMove }),
    begin: async (move) => {
      begun = { ...move, at };
      await writeLocalBaseRecord(root, { ...previous, begunMove: begun });
    },
    at,
  };
  const aligned: LocalBaseAlignment =
    (await fetchLocalBaseRemote(root)) === "failed"
      ? {
          status: "held",
          reason: "fetch_failed",
          head: (await git(root, ["rev-parse", "HEAD"])).trim(),
        }
      : await alignLocalBase(root, moves);
  const record = nextLocalBaseRecord(previous, aligned, at, begun);
  if (begun !== undefined || JSON.stringify(record) !== JSON.stringify(previous))
    await writeLocalBaseRecord(root, record);
  return record;
}

/** A resident's `keepLocalBase` for the checkout at `root`. */
export function localBaseKeeper(root: string): () => Promise<LocalBaseRecord> {
  return () => alignAndRecordLocalBase(root, new Date().toISOString());
}
