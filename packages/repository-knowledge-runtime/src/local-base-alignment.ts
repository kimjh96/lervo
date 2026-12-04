// ADR-0704: the checkout's base branch is a copy of the remote base that Lervo keeps current, plus
// Lervo's own commits that are not published yet. Lervo moves it after each publication cycle by a
// fast-forward or `reset --keep`, never by a merge, and never past a commit of the owner's.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { baseBranchCommits, type LervoBaseCommit } from "./base-branch-commits.js";
import { KNOWLEDGE_OUTPUT_COMMIT_IDENTITY } from "./knowledge-output-commit.js";
import {
  git,
  KnowledgePublicationGitError,
  remoteTrackingHead,
} from "./knowledge-publication-git.js";
import type { KnowledgePublicationSettings } from "./knowledge-publication-settings.js";
import {
  withKnowledgePublicationLocalBase,
  writeKnowledgePublicationState,
  type KnowledgePublicationLocalBaseHold,
  type KnowledgePublicationLocalBaseRecord,
  type KnowledgePublicationState,
} from "./knowledge-publication-state.js";

/** The reflog entry of every move, so `git reflog <base>` names the old tip as the undo. */
const REFLOG_ACTION = "lervo: keep the base branch at its remote copy";
/** Lervo's own Git work never runs the owner's hooks or signing. */
const QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false"];

/** What a cycle passes in about Lervo's commits on the branch. */
export interface LocalBaseCarried {
  /** Commits a merged publication carried. */
  readonly published: ReadonlySet<string>;
  /** Superseded commits, which leave the branch. Declined ones stay, and are replayed. */
  readonly excluded: ReadonlySet<string>;
  /** Whether a publication pull request is open, whose commits must keep their ids until it ends. */
  readonly publicationOpen: boolean;
}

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
  | { status: "held"; reason: KnowledgePublicationLocalBaseHold["reason"]; head: string };

const isAncestor = (root: string, commit: string, of: string) =>
  git(root, ["merge-base", "--is-ancestor", commit, of], "sync").then(
    () => true,
    () => false,
  );

/** The commits of `local` whose patch the remote base already holds, by `git cherry`. */
async function upstreamPatches(root: string, remote: string, local: string): Promise<Set<string>> {
  return new Set(
    (await git(root, ["cherry", remote, local], "sync"))
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2).trim()),
  );
}

/**
 * Whether `pick`'s stopped cherry-pick stopped only because the base already holds its change.
 * Git exits 1 for both an empty pick and a conflict; only the unmerged paths tell them apart.
 */
async function emptyPick(worktree: string): Promise<boolean> {
  const unmerged = await git(worktree, ["ls-files", "--unmerged"], "sync").catch(() => "x");
  if (unmerged.trim() !== "") return false;
  return git(worktree, ["diff", "--cached", "--quiet"], "sync").then(
    () => true,
    () => false,
  );
}

/**
 * Replays `commits` onto `remote` in a temporary worktree, each with its own committer date, so the
 * same input yields the same commits as the publication's own replay. A pick the base already holds
 * is dropped. Returns the new tip, or null when a pick conflicts.
 */
async function replayOnto(
  root: string,
  remote: string,
  commits: readonly LervoBaseCommit[],
): Promise<string | null> {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-base-alignment-"));
  const worktree = resolve(directory, "tree");
  try {
    await git(root, [...QUIET, "worktree", "add", "--quiet", "--detach", worktree, remote], "sync");
    for (const commit of commits) {
      const env = { ...KNOWLEDGE_OUTPUT_COMMIT_IDENTITY, GIT_COMMITTER_DATE: commit.committerDate };
      try {
        await git(worktree, [...QUIET, "cherry-pick", "--allow-empty", commit.sha], "sync", env);
      } catch (error) {
        if (!(error instanceof KnowledgePublicationGitError) || !(await emptyPick(worktree))) {
          await git(worktree, ["cherry-pick", "--abort"], "sync").catch(() => "");
          if (error instanceof KnowledgePublicationGitError && error.exitCode === 1) return null;
          throw error;
        }
        await git(worktree, [...QUIET, "cherry-pick", "--skip"], "sync", env);
      }
    }
    return (await git(worktree, ["rev-parse", "HEAD"], "sync")).trim();
  } finally {
    await git(root, ["worktree", "remove", "--force", worktree], "sync").catch(() => "");
    await rm(directory, { recursive: true, force: true });
    await git(root, ["worktree", "prune"], "sync").catch(() => "");
  }
}

/**
 * Brings the checked-out base branch to the remote base as the last fetch saw it, keeping Lervo's
 * unpublished commits on top. It fast-forwards when the branch holds nothing else. Otherwise the
 * Lervo commits that are not upstream by patch, not carried by a merged publication, and not
 * superseded (`excluded`) are replayed onto the remote base, declined ones included, and the
 * branch moves there by `reset --keep`. While a publication pull request is open and nothing on the branch landed, the
 * branch keeps its commits' ids, which that pull request carries (`publication_open`). A commit of
 * the owner's or a merge leaves the branch as it is, and so does a replay conflict or a refused
 * reset. Throws when Git fails.
 */
export async function alignLocalBase(
  root: string,
  settings: KnowledgePublicationSettings,
  carried: LocalBaseCarried,
): Promise<LocalBaseAlignment> {
  const branch = (
    await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], "sync").catch(() => "")
  ).trim();
  if (branch !== settings.baseBranch) return { status: "not_on_base" };
  const remote = await remoteTrackingHead(root, settings, settings.baseBranch);
  if (remote === null) return { status: "no_remote_base" };
  const head = (await git(root, ["rev-parse", "HEAD"], "sync")).trim();
  if (head === remote) return { status: "current" };
  // A fast-forward: the branch holds nothing the remote lacks.
  if (await isAncestor(root, head, remote)) return move(root, head, remote, 0, false);
  const commits = await baseBranchCommits(root, remote, head);
  if (commits.other.length > 0) return { status: "held", reason: "other_commits", head };
  const upstream =
    commits.lervo.length === 0 ? new Set<string>() : await upstreamPatches(root, remote, head);
  const replay = commits.lervo.filter(
    ({ sha }) => !upstream.has(sha) && !carried.published.has(sha) && !carried.excluded.has(sha),
  );
  if (replay.length === commits.lervo.length && commits.landed.length === 0) {
    if (await isAncestor(root, remote, head)) return { status: "current" };
    // ADR-0602: an open publication's waits are keyed to these commits' ids.
    if (carried.publicationOpen) return { status: "held", reason: "publication_open", head };
  }
  const target = replay.length === 0 ? remote : await replayOnto(root, remote, replay);
  if (target === null) return { status: "held", reason: "replay_conflict", head };
  return move(root, head, target, replay.length, true);
}

/**
 * Moves the checked-out branch from `head` to `target` by `reset --keep`, which refuses instead of
 * touching an uncommitted edit or an untracked file at a path the move changes. A commit that
 * landed since `head` was read is not part of `target`, so the move waits for the next cycle.
 */
async function move(
  root: string,
  head: string,
  target: string,
  replayed: number,
  rewritten: boolean,
): Promise<LocalBaseAlignment> {
  if ((await git(root, ["rev-parse", "HEAD"], "sync")).trim() !== head)
    return { status: "pending" };
  const moved = await git(root, [...QUIET, "reset", "--keep", "--quiet", target], "sync", {
    GIT_REFLOG_ACTION: REFLOG_ACTION,
  }).then(
    () => true,
    () => false,
  );
  return moved
    ? { status: "moved", from: head, to: target, replayed, rewritten }
    : { status: "held", reason: "local_changes", head };
}

/**
 * The publication state's local base record after an alignment. The same hold keeps its first head
 * and time, a move or a current branch ends it, and an alignment that failed or ran off the base
 * branch says nothing new, so the previous hold stays. A move that rewrote the branch replaces the
 * last move, so its undo can be shown; a fast-forward needs none.
 */
export function nextLocalBaseRecord(
  previous: KnowledgePublicationLocalBaseRecord,
  aligned: LocalBaseAlignment | null,
  at: string,
): KnowledgePublicationLocalBaseRecord {
  if (aligned === null || aligned.status === "not_on_base") return previous;
  const localBaseMove =
    aligned.status === "moved" && aligned.rewritten
      ? { from: aligned.from, to: aligned.to, replayed: aligned.replayed, at }
      : previous.localBaseMove;
  const move = localBaseMove === undefined ? {} : { localBaseMove };
  if (aligned.status !== "held") return move;
  return {
    localBase:
      previous.localBase?.reason === aligned.reason
        ? previous.localBase
        : { reason: aligned.reason, head: aligned.head, since: at },
    ...move,
  };
}

/**
 * Aligns the local base and records a changed record at once, so a cycle that ends before it
 * writes its state keeps it too. Returns the record.
 */
export async function alignAndRecordLocalBase(
  root: string,
  settings: KnowledgePublicationSettings,
  previous: KnowledgePublicationState | null,
  input: { carried: LocalBaseCarried; at: string },
): Promise<KnowledgePublicationLocalBaseRecord> {
  const aligned = await alignLocalBase(root, settings, input.carried).catch(() => null);
  const record = nextLocalBaseRecord(previous ?? {}, aligned, input.at);
  if (
    previous !== null &&
    (record.localBase !== previous.localBase || record.localBaseMove !== previous.localBaseMove)
  )
    await writeKnowledgePublicationState(root, withKnowledgePublicationLocalBase(previous, record));
  return record;
}
