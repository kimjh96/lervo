// ADR-0704: the checkout's base branch is a copy of the remote base that Lervo keeps current, plus
// any of Lervo's own commits still on it. After each resident cycle Lervo fetches that one branch
// and moves the local branch by a fast-forward or `reset --keep`, never by a merge, and never past
// a commit of the owner's.
// ADR-0708 retired knowledge publication, so the move no longer reads publication state: the base
// branch and its remote copy come from the checkout, and the record is a private file of its own.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { baseBranchCommits, type LervoBaseCommit } from "./base-branch-commits.js";
import { repositoryBaseBranch } from "./checkout-base-branch.js";
import { KNOWLEDGE_OUTPUT_COMMIT_IDENTITY } from "./knowledge-output-commit.js";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

const execute = promisify(execFile);

/** The reflog entry of every move, so `git reflog <base>` names the old tip as the undo. */
const REFLOG_ACTION = "lervo: keep the base branch at its remote copy";
/** Lervo's own Git work never runs the owner's hooks or signing. */
const QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false"];
const REMOTE = "origin";
/** How long the base branch's fetch may take before the cycle records `fetch_failed`. */
const FETCH_TIMEOUT_MS = 60_000;

export const LOCAL_BASE_RECORD_PATH = ".lervo/state/knowledge/local-base.json";

export class LocalBaseGitError extends Error {
  constructor(
    readonly exitCode: number | null,
    options?: ErrorOptions,
  ) {
    super("Keeping the base branch at its remote copy failed in Git.", options);
    this.name = "LocalBaseGitError";
  }
}

async function git(
  root: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  timeout = 120_000,
): Promise<string> {
  try {
    // ADR-0602: the limit is an abort signal, not a global timer, so an idle owner's cycle tail
    // arms no timer while Git runs.
    const { stdout } = await execute("git", ["-C", root, ...args], {
      maxBuffer: 16 * 1024 * 1024,
      signal: AbortSignal.timeout(timeout),
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
    });
    return stdout;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new LocalBaseGitError(typeof code === "number" ? code : null, { cause: error });
  }
}

/** Why the base branch stays where it is. */
export type LocalBaseHoldReason =
  | "other_commits"
  | "replay_conflict"
  | "local_changes"
  /** Fetching the remote base failed, so the remote copy may be stale and the branch stays. */
  | "fetch_failed";

export interface LocalBaseHold {
  reason: LocalBaseHoldReason;
  head: string;
  since: string;
}

/** The last move that rewrote the branch, which `git reset --keep <from>` undoes. */
export interface LocalBaseMove {
  from: string;
  to: string;
  replayed: number;
  at: string;
}

/** The private record attention reads: the current hold, the last rewrite, and its acknowledgement. */
export interface LocalBaseRecord {
  localBase?: LocalBaseHold;
  localBaseMove?: LocalBaseMove;
  /** The `to` of the last move the owner acknowledged, which ends its notice. */
  acknowledgedMove?: string;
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
  | { status: "held"; reason: LocalBaseHoldReason; head: string };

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
    await git(root, [...QUIET, "worktree", "add", "--quiet", "--detach", worktree, remote]);
    for (const commit of commits) {
      const env = { ...KNOWLEDGE_OUTPUT_COMMIT_IDENTITY, GIT_COMMITTER_DATE: commit.committerDate };
      try {
        await git(worktree, [...QUIET, "cherry-pick", "--allow-empty", commit.sha], env);
      } catch (error) {
        if (!(error instanceof LocalBaseGitError) || !(await emptyPick(worktree))) {
          await git(worktree, ["cherry-pick", "--abort"]).catch(() => "");
          if (error instanceof LocalBaseGitError && error.exitCode === 1) return null;
          throw error;
        }
        await git(worktree, [...QUIET, "cherry-pick", "--skip"], env);
      }
    }
    return (await git(worktree, ["rev-parse", "HEAD"])).trim();
  } finally {
    await git(root, ["worktree", "remove", "--force", worktree]).catch(() => "");
    await rm(directory, { recursive: true, force: true });
    await git(root, ["worktree", "prune"]).catch(() => "");
  }
}

/**
 * Brings the checked-out base branch to its remote copy as the last fetch saw it, keeping Lervo's
 * own commits on top. It fast-forwards when the branch holds nothing else. Otherwise the Lervo
 * commits the remote does not hold by patch are replayed onto the remote base, and the branch moves
 * there by `reset --keep`. A commit of the owner's or a merge leaves the branch as it is, and so
 * does a replay conflict or a refused reset. Throws when Git fails. It reads the last fetch only;
 * `alignAndRecordLocalBase` fetches first.
 */
export async function alignLocalBase(root: string): Promise<LocalBaseAlignment> {
  const base = await repositoryBaseBranch(root).catch(() => null);
  const branch = (
    await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "")
  ).trim();
  if (base === null || branch !== base) return { status: "not_on_base" };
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
  if (await isAncestor(root, head, remote)) return move(root, head, remote, 0, false);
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
  if ((await git(root, ["rev-parse", "HEAD"])).trim() !== head) return { status: "pending" };
  const moved = await git(root, [...QUIET, "reset", "--keep", "--quiet", target], {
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
 * The record after an alignment. The same hold keeps its first head and time, a move or a current
 * branch ends it, and an alignment that failed or ran off the base branch says nothing new, so the
 * previous hold stays. A move that rewrote the branch replaces the last move, so its undo can be
 * shown; a fast-forward needs none. The acknowledgement carries over.
 */
export function nextLocalBaseRecord(
  previous: LocalBaseRecord,
  aligned: LocalBaseAlignment | null,
  at: string,
): LocalBaseRecord {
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
  };
}

const HOLD_REASONS: readonly LocalBaseHoldReason[] = [
  "other_commits",
  "replay_conflict",
  "local_changes",
  "fetch_failed",
];
const COMMIT = /^[0-9a-f]{40,64}$/u;

/** The private record, or an empty one when it is absent or unreadable. */
export async function readLocalBaseRecord(root: string): Promise<LocalBaseRecord> {
  const file = await readPrivateJsonFile(resolve(root, LOCAL_BASE_RECORD_PATH), 4_096).catch(
    () => null,
  );
  if (file?.status !== "read") return {};
  const value = file.value as Partial<LocalBaseRecord & { schemaVersion: number }> | null;
  if (value?.schemaVersion !== 1) return {};
  const hold = value.localBase;
  const move = value.localBaseMove;
  return {
    ...(hold !== undefined &&
    HOLD_REASONS.includes(hold.reason) &&
    COMMIT.test(hold.head) &&
    typeof hold.since === "string"
      ? { localBase: hold }
      : {}),
    ...(move !== undefined &&
    COMMIT.test(move.from) &&
    COMMIT.test(move.to) &&
    Number.isInteger(move.replayed) &&
    typeof move.at === "string"
      ? { localBaseMove: move }
      : {}),
    ...(typeof value.acknowledgedMove === "string" && COMMIT.test(value.acknowledgedMove)
      ? { acknowledgedMove: value.acknowledgedMove }
      : {}),
  };
}

async function writeLocalBaseRecord(root: string, record: LocalBaseRecord): Promise<void> {
  await writePrivateJsonFile(resolve(root, LOCAL_BASE_RECORD_PATH), {
    schemaVersion: 1,
    ...record,
  });
}

/**
 * Fetches only the base branch into its remote-tracking ref, as a workspace start does: an
 * explicit refspec, no tags, no `FETCH_HEAD`, and no Git maintenance in the owner's checkout. Off
 * the base branch, or without an `origin` remote, there is nothing to fetch.
 */
export async function fetchLocalBaseRemote(
  root: string,
): Promise<"fetched" | "failed" | "skipped"> {
  const base = await repositoryBaseBranch(root).catch(() => null);
  const branch = (
    await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "")
  ).trim();
  if (base === null || branch !== base) return "skipped";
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
    undefined,
    FETCH_TIMEOUT_MS,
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
  const aligned: LocalBaseAlignment =
    (await fetchLocalBaseRemote(root)) === "failed"
      ? {
          status: "held",
          reason: "fetch_failed",
          head: (await git(root, ["rev-parse", "HEAD"])).trim(),
        }
      : await alignLocalBase(root);
  const record = nextLocalBaseRecord(previous, aligned, at);
  if (JSON.stringify(record) !== JSON.stringify(previous)) await writeLocalBaseRecord(root, record);
  return record;
}

/** A resident's `keepLocalBase` for the checkout at `root`. */
export function localBaseKeeper(root: string): () => Promise<LocalBaseRecord> {
  return () => alignAndRecordLocalBase(root, new Date().toISOString());
}

/** `lervo knowledge convergence owner acknowledge`: ends the notice of the last rewriting move. */
export async function acknowledgeLocalBaseMove(root: string): Promise<LocalBaseRecord> {
  const previous = await readLocalBaseRecord(root);
  if (previous.localBaseMove === undefined) return previous;
  const record = { ...previous, acknowledgedMove: previous.localBaseMove.to };
  await writeLocalBaseRecord(root, record);
  return record;
}
