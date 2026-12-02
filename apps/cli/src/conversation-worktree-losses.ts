// What a conversation's worktree holds that its removal could lose (ADR-0700, "Git holds its work
// here"): changes, commits no branch here holds, Git state that lives in the worktree's own
// `.git/worktrees/<name>`, and ignored files that cannot be rebuilt. It only reads, and it asks no
// remote. What it cannot read counts as something that could be lost.
import { access } from "node:fs/promises";
import { resolve } from "node:path";

import type { ConversationKeptReasonV1 } from "@lervo/application-contract";

import { rebuildableDirectory, rebuildableFile } from "./rebuildable-files.js";
import { runGit } from "./workspace-base-git.js";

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
async function checkouts(worktree: string): Promise<{ left: string[] } | null> {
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
  return { left: [...left] };
}

/** Whether any of `commits` is reachable from no branch and no remote; true when Git cannot say. */
async function onlyInReflog(root: string, commits: readonly string[]): Promise<boolean> {
  if (commits.length === 0) return false;
  const found = await runGit(root, [
    "rev-list",
    "--max-count=1",
    "--ignore-missing",
    ...commits,
    "--not",
    "--branches",
    "--remotes",
  ]).catch(() => null);
  return found !== "";
}

/** Every entry a NUL-separated list of Git holds. */
async function listed(worktree: string, ...arguments_: string[]): Promise<string[]> {
  const output = await runGit(worktree, ["ls-files", "-z", ...arguments_], { raw: true });
  return output.split("\0").filter((entry) => entry !== "");
}

const IGNORED = ["--others", "--ignored", "--exclude-standard"];

/** Whether the worktree holds a file Git ignores that is not known to be written again. */
async function holdsUnknownIgnored(worktree: string): Promise<boolean> {
  const tracked = new Set(await listed(worktree, "--cached"));
  for (const entry of await listed(worktree, ...IGNORED, "--directory")) {
    if (entry.endsWith("/") && (await rebuildableDirectory(worktree, entry, tracked))) continue;
    const files = entry.endsWith("/") ? await listed(worktree, ...IGNORED, "--", entry) : [entry];
    for (const file of files) {
      // Git lists another repository as a directory and never looks into it.
      if (file.endsWith("/") || !(await rebuildableFile(worktree, file, tracked))) return true;
    }
  }
  return false;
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

async function firstLoss(root: string, worktree: string): Promise<ConversationKeptReasonV1 | null> {
  // No setting of the repository may hide a change here.
  const status = ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"];
  const plain = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"];
  if ((await runGit(worktree, [...plain, ...status])) !== "") return "uncommitted_changes";
  if (await holdsHiddenChange(worktree)) return "uncommitted_changes";
  // A submodule has commits, changes, and stashes of its own, which nothing here looks at.
  if ((await listed(worktree, "--stage")).some((entry) => entry.startsWith("160000 ")))
    return "not_checked";
  const reflog = await checkouts(worktree);
  // A reflog that does not read may hold the only reference to a commit.
  if (reflog === null) return "not_checked";
  const head = await runGit(worktree, ["rev-parse", "HEAD"]);
  if (await onlyInReflog(root, [head, ...reflog.left])) return "reflog_only_commits";
  const gitDirectory = await runGit(worktree, ["rev-parse", "--absolute-git-dir"]);
  const operations = await Promise.all(
    OPERATIONS.map((name) => exists(resolve(gitDirectory, name))),
  );
  if (operations.some(Boolean)) return "operation_in_progress";
  if ((await runGit(worktree, ["for-each-ref", "--count=1", "refs/worktree/"])) !== "")
    return "worktree_refs";
  return (await holdsUnknownIgnored(worktree)) ? "ignored_files" : null;
}

/** The first thing that removing the worktree could lose, or null when Git here holds its work. */
export async function worktreeLoss(
  root: string,
  worktree: string,
): Promise<ConversationKeptReasonV1 | null> {
  return firstLoss(root, worktree).catch(() => "not_checked" as const);
}
