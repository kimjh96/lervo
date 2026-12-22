// What becomes of a worktree that is to go, of a finished conversation (ADR-0700, ADR-0703) or of one
// its owner removes (ADR-0867): it goes, it is left, or it keeps the conversation open. Only two
// things are certain: what Git holds, and a directory the tool that made it marked as its own. What
// is not certain is carried out and kept (ADR-0868), never
// sorted by its name. It only reads, and it asks no remote.
import { access } from "node:fs/promises";
import { resolve } from "node:path";

import type { ConversationKeptReasonV1 } from "@lervo/application-contract";

import { holdsNoRepository, toolMarks } from "./conversation-worktree-marks.js";
import { runGit } from "./workspace-base-git.js";

export type WorktreeState =
  /**
   * Nothing is lost once the files at `carry` are carried out, and refs of the close keep
   * `commits`, which only the worktree's reflog reaches.
   */
  | {
      readonly kind: "remove";
      readonly carry: readonly string[];
      readonly commits: readonly string[];
    }
  /** Finished, but it holds what the close cannot keep: the conversation closes, the folder stays. */
  | { readonly kind: "leave"; readonly reason: ConversationKeptReasonV1 }
  /** Not finished, or not known to be: the conversation stays open. */
  | { readonly kind: "open"; readonly reason: ConversationKeptReasonV1 };

/**
 * What an uncommitted change means: work that goes on, or, once its owner chose to remove the
 * worktree with its changes, something a copy of its own keeps (`retired-workspace-changes.ts`).
 */
export type UncommittedChanges = "open" | "copied";

/** Git's files for an operation that is still in progress. */
const OPERATIONS = [
  "rebase-merge",
  "rebase-apply",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "BISECT_LOG",
  "sequencer",
];
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const CHECKOUT = "checkout: moving from ";
const RESET = "reset: moving to ";
/** Commits only a reflog reaches that a close keeps under refs; past this, the worktree is left. */
const MAXIMUM_KEPT_COMMITS = 64;

const lines = (text: string) => text.split("\n").filter((line) => line !== "");
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/**
 * Every commit the worktree's `HEAD` was on before it moved by a checkout or a reset. A commit left
 * that way, from a detached `HEAD`, a reset, or a branch deleted since, may be one only this reflog
 * reaches. Null when the reflog cannot be read.
 */
async function leftBehind(worktree: string): Promise<string[] | null> {
  const log = await runGit(worktree, ["reflog", "show", "--format=%H %gs", "HEAD"]).catch(
    () => null,
  );
  if (log === null) return null;
  // Newest first: the entry after a move names the commit `HEAD` was on before it.
  const entries = lines(log).map((line) => {
    const space = line.indexOf(" ");
    return { commit: line.slice(0, space), subject: line.slice(space + 1) };
  });
  const left = new Set<string>();
  for (const [index, { subject }] of entries.entries()) {
    if (!subject.startsWith(CHECKOUT) && !subject.startsWith(RESET)) continue;
    const before = entries[index + 1]?.commit;
    if (before !== undefined && COMMIT.test(before)) left.add(before);
  }
  return [...left];
}

/**
 * Those of `commits` that no branch and no remote reaches; null when Git cannot say. A commit Git no
 * longer has is not among them. One walk lists every commit only they reach, so each of them that is
 * in it is one of those.
 */
async function onlyInReflog(
  worktree: string,
  commits: readonly string[],
): Promise<string[] | null> {
  const candidates = [...new Set(commits)];
  if (candidates.length === 0) return [];
  const walk = ["rev-list", "--ignore-missing", ...candidates, "--not", "--branches", "--remotes"];
  const reached = await runGit(worktree, walk).catch(() => null);
  if (reached === null) return null;
  const only = new Set(reached.split("\n"));
  return candidates.filter((commit) => only.has(commit));
}

/** Every entry a NUL-separated list of Git holds. */
async function listed(worktree: string, ...arguments_: string[]): Promise<string[]> {
  const output = await runGit(worktree, ["ls-files", "-z", ...arguments_], { raw: true });
  return output.split("\0").filter((entry) => entry !== "");
}

/** `paths` without those inside another of them, which go with it. */
const outermost = (paths: readonly string[]): string[] => {
  const all = new Set(paths);
  const inside = (path: string) =>
    path
      .split("/")
      .some((_, index, parts) => index > 0 && all.has(parts.slice(0, index).join("/")));
  return [...all].filter((path) => !inside(path)).sort();
};

/**
 * What a close carries out of the worktree: everything Git ignores in it that no tool marked as
 * its own, whatever it is, since only its maker could say whether it is the only copy (ADR-0868).
 * Null when one of them holds another repository, whose worktrees a move would break.
 */
async function carriedIn(worktree: string): Promise<string[] | null> {
  const marked = await toolMarks(worktree, new Set(await listed(worktree, "--cached")));
  const ignored = ["--others", "--ignored", "--exclude-standard", "--directory"];
  const carry: string[] = [];
  for (const entry of await listed(worktree, ...ignored)) {
    const directory = entry.endsWith("/");
    if (directory && (await marked(entry))) continue;
    if (directory && !(await holdsNoRepository(resolve(worktree, entry)))) return null;
    carry.push(entry.replace(/\/+$/u, ""));
  }
  return outermost(carry);
}

/** Whether a file differs that Git was told not to look at, with a flag of its index. */
async function holdsHiddenChange(worktree: string): Promise<boolean> {
  for (const entry of await listed(worktree, "-v")) {
    const [flag = "", path = ""] = [entry.slice(0, 1), entry.slice(2)];
    const assumed = flag !== flag.toUpperCase();
    if (!assumed && flag !== "S") continue;
    if (!(await exists(resolve(worktree, path)))) continue;
    const [file, index] = await Promise.all([
      runGit(worktree, ["hash-object", "--", path]),
      runGit(worktree, ["rev-parse", `:./${path}`]),
    ]);
    if (file !== index) return true;
  }
  return false;
}

/** Whether work is still going on in the worktree, or that could not be told. */
async function unfinished(
  worktree: string,
  uncommitted: UncommittedChanges,
): Promise<ConversationKeptReasonV1 | null> {
  // No setting of the repository may hide a change here.
  const plain = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"];
  const status = ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"];
  if (uncommitted === "open" && (await runGit(worktree, [...plain, ...status])) !== "")
    return "uncommitted_changes";
  const gitDirectory = await runGit(worktree, ["rev-parse", "--absolute-git-dir"]);
  const operations = await Promise.all(
    OPERATIONS.map((name) => exists(resolve(gitDirectory, name))),
  );
  return operations.some(Boolean) ? "operation_in_progress" : null;
}

type Removal = Omit<Extract<WorktreeState, { kind: "remove" }>, "kind">;

/** The first thing in the worktree that may be the only copy, or what its close keeps. */
async function uncertain(worktree: string): Promise<ConversationKeptReasonV1 | Removal> {
  if (await holdsHiddenChange(worktree)) return "hidden_changes";
  // A submodule has commits, changes, and stashes of its own, which nothing here looks into.
  if ((await listed(worktree, "--stage")).some((entry) => entry.startsWith("160000 ")))
    return "not_checked";
  const left = await leftBehind(worktree);
  // A reflog that does not read may hold the only reference to a commit.
  if (left === null) return "not_checked";
  const head = await runGit(worktree, ["rev-parse", "HEAD"]);
  const commits = await onlyInReflog(worktree, [head, ...left]);
  if (commits === null) return "not_checked";
  if (commits.length > MAXIMUM_KEPT_COMMITS) return "reflog_only_commits";
  if ((await runGit(worktree, ["for-each-ref", "--count=1", "refs/worktree/"])) !== "")
    return "worktree_refs";
  const carry = await carriedIn(worktree);
  return carry === null ? "ignored_files" : { carry, commits };
}

/** What becomes of the worktree now; what cannot be told never removes anything. */
export async function worktreeState(
  worktree: string,
  uncommitted: UncommittedChanges = "open",
): Promise<WorktreeState> {
  const open = await unfinished(worktree, uncommitted).catch(() => "not_checked" as const);
  if (open !== null) return { kind: "open", reason: open };
  const leave = await uncertain(worktree).catch(() => "not_checked" as const);
  return typeof leave === "string"
    ? { kind: "leave", reason: leave }
    : { kind: "remove", ...leave };
}
