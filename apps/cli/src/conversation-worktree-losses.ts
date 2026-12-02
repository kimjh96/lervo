// What a conversation's worktree holds that its removal could lose (ADR-0700, "Git holds its work
// here"): changes, commits no branch here holds, Git state that lives in the worktree's own
// `.git/worktrees/<name>`, and ignored files that cannot be rebuilt. It only reads, and it asks no
// remote. What it cannot read counts as something that could be lost.
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { ConversationKeptReasonV1 } from "@lervo/application-contract";
import { holdsOnlyClaimHandler } from "@lervo/repository-knowledge";

import { runGit } from "./workspace-base-git.js";

/** Files in one ignored directory judged one by one; past this, the directory counts as a loss. */
const MAXIMUM_IGNORED_FILES = 20_000;
/** Git's files for an operation that is still in progress. */
const OPERATIONS = [
  "rebase-merge",
  "rebase-apply",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "BISECT_LOG",
];
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const CHECKOUT = "checkout: moving from ";
const RESET = "reset: moving to ";

/** Directories whose contents a build or an install writes again. */
const REBUILT_DIRECTORIES = new Set([
  "node_modules",
  "target",
  "dist",
  "build",
  "coverage",
  ".turbo",
]);
/** Paths under which every file is generated: Tauri's schemas and the bundled sidecars. */
const REBUILT_PREFIXES = [
  ["src-tauri", "gen"],
  ["src-tauri", "binaries"],
] as const;
/** Lervo's own state in a worktree. */
const LERVO_REBUILT = new Set(["data", "run", "state"]);
/** Claude Code's local settings, which Lervo writes for a hosted session. */
const LOCAL_SETTINGS_FILE = ".claude/settings.local.json";

/**
 * Whether an ignored file can be rebuilt, judged by its own path relative to the worktree, never by
 * its top-level directory. `.claude/settings.local.json` counts only when its bytes are the core's,
 * because the owner may have added permissions there (invariant 5).
 */
export function rebuildableIgnoredPath(path: string, localSettingsAreLervos: boolean): boolean {
  const parts = path.split("/").filter((part) => part !== "");
  if (path === LOCAL_SETTINGS_FILE) return localSettingsAreLervos;
  if (parts.at(-1)?.endsWith(".tsbuildinfo") === true) return true;
  if (parts[0] === ".lervo" && parts[1] !== undefined && LERVO_REBUILT.has(parts[1])) return true;
  // The file's own name is not a directory that a build writes.
  if (parts.slice(0, -1).some((part) => REBUILT_DIRECTORIES.has(part))) return true;
  return REBUILT_PREFIXES.some(([first, second]) =>
    parts.some(
      (part, index) => part === first && parts[index + 1] === second && index + 2 < parts.length,
    ),
  );
}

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

/** How many ignored files under the worktree cannot be rebuilt. */
async function unrebuildableIgnored(worktree: string): Promise<number> {
  const listed = lines(
    await runGit(worktree, [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ]),
  );
  const settings = await readFile(resolve(worktree, LOCAL_SETTINGS_FILE), "utf8").catch(() => null);
  const lervos = settings !== null && holdsOnlyClaimHandler(settings);
  // Git can list a directory and a file inside it both, so each file counts once.
  const unrebuildable = new Set<string>();
  for (const entry of listed) {
    if (!entry.endsWith("/")) {
      if (!rebuildableIgnoredPath(entry, lervos)) unrebuildable.add(entry);
      continue;
    }
    // A directory a build writes holds nothing else; any other is judged file by file.
    if (rebuildableIgnoredPath(`${entry}file`, lervos)) continue;
    const files = lines(
      await runGit(worktree, [
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--",
        entry,
      ]),
    );
    if (files.length > MAXIMUM_IGNORED_FILES) unrebuildable.add(entry);
    else
      for (const file of files) if (!rebuildableIgnoredPath(file, lervos)) unrebuildable.add(file);
  }
  return unrebuildable.size;
}

async function firstLoss(root: string, worktree: string): Promise<ConversationKeptReasonV1 | null> {
  if ((await runGit(worktree, ["status", "--porcelain", "--untracked-files=normal"])) !== "")
    return "uncommitted_changes";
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
  return (await unrebuildableIgnored(worktree)) > 0 ? "ignored_files" : null;
}

/** The first thing that removing the worktree could lose, or null when Git here holds its work. */
export async function worktreeLoss(
  root: string,
  worktree: string,
): Promise<ConversationKeptReasonV1 | null> {
  return firstLoss(root, worktree).catch(() => "not_checked" as const);
}
