// What a conversation's worktree holds that its removal could lose (ADR-0695, "Its work is
// recoverable"): changes, commits no other ref holds, Git state that lives in the worktree's own
// `.git/worktrees/<name>`, and ignored files that cannot be rebuilt. It only reads.
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { holdsOnlyClaimHandler } from "@lervo/repository-knowledge";

import {
  type ConversationFacts,
  LOCAL_SETTINGS_FILE,
  rebuildableIgnoredPath,
} from "./conversation-sweep-rules.js";
import { tipMergedIntoDefault } from "./hosted-branch-merged.js";
import { runGit } from "./workspace-base-git.js";

/** Files in one ignored directory the sweep judges one by one; past this, the directory keeps. */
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
const CHECKOUT = /^checkout: moving from (\S+) to (\S+)$/u;
const RESET = "reset: moving to ";

/** What the sweep needs from a worktree, beyond the rules' own facts. */
export interface WorktreeFacts {
  worktree: ConversationFacts["worktree"];
  /** Whether `HEAD` and every branch are in the default branch, by the retire rule. */
  allInDefaultBranch: boolean;
  /** The branches of the conversation that still exist: its record's and every one checked out. */
  branches: string[];
  head: string;
}

const lines = (text: string) => text.split("\n").filter((line) => line !== "");
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** Whether any ref under `prefixes` contains `commit`. */
async function contained(root: string, commit: string, prefixes: string[]): Promise<boolean> {
  const found = await runGit(root, [
    "for-each-ref",
    "--count=1",
    `--contains=${commit}`,
    "--format=%(refname)",
    ...prefixes,
  ]).catch(() => "");
  return found !== "";
}

const refExists = (root: string, ref: string) =>
  runGit(root, ["rev-parse", "--verify", "--quiet", ref]).then(
    () => true,
    () => false,
  );

/**
 * The worktree's `HEAD` reflog: the branches it checked out, and the commits `HEAD` left that only
 * this reflog may reach, by leaving a detached `HEAD` or by a reset.
 */
async function checkouts(worktree: string): Promise<{ branches: string[]; left: string[] }> {
  const log = await runGit(worktree, ["reflog", "show", "--format=%H %gs", "HEAD"]).catch(() => "");
  // Newest first: the entry after a reset names the commit `HEAD` was on before it.
  const entries = lines(log).map((line) => {
    const space = line.indexOf(" ");
    return { commit: line.slice(0, space), subject: line.slice(space + 1) };
  });
  const branches = new Set<string>();
  const left = new Set<string>();
  for (const [index, { subject }] of entries.entries()) {
    if (subject.startsWith(RESET)) {
      const before = entries[index + 1]?.commit;
      if (before !== undefined && COMMIT.test(before)) left.add(before);
      continue;
    }
    const match = CHECKOUT.exec(subject);
    if (match === null) continue;
    const [, from = "", to = ""] = match;
    for (const name of [from, to]) if (!COMMIT.test(name)) branches.add(name);
    if (COMMIT.test(from)) left.add(from);
  }
  return { branches: [...branches], left: [...left] };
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

/** Reads what the sweep judges in the worktree of a conversation whose record names `branch`. */
export async function worktreeFacts(
  root: string,
  worktree: string,
  branch: string,
): Promise<WorktreeFacts> {
  const head = await runGit(worktree, ["rev-parse", "HEAD"]);
  const { branches: checkedOut, left } = await checkouts(worktree);
  const branches: string[] = [];
  for (const name of new Set([branch, ...checkedOut]))
    if (await refExists(root, `refs/heads/${name}`)) branches.push(name);
  const tips = [head, ...branches.map((name) => `refs/heads/${name}`)];
  let allInDefaultBranch = true;
  let unpushed = false;
  for (const tip of tips) {
    const merged = await tipMergedIntoDefault(root, tip).catch(() => false);
    allInDefaultBranch &&= merged;
    if (!merged && !(await contained(root, tip, ["refs/remotes"]))) unpushed = true;
  }
  let reflogOnly = false;
  for (const commit of left)
    if (!(await contained(root, commit, ["refs/heads", "refs/remotes"]))) reflogOnly = true;
  const gitDirectory = await runGit(worktree, ["rev-parse", "--absolute-git-dir"]);
  const operations = await Promise.all(
    OPERATIONS.map((name) => exists(resolve(gitDirectory, name))),
  );
  const status = await runGit(worktree, ["status", "--porcelain", "--untracked-files=normal"]);
  const worktreeRefs = await runGit(worktree, ["for-each-ref", "--count=1", "refs/worktree/"]);
  return {
    head,
    branches,
    allInDefaultBranch,
    worktree: {
      uncommitted: status !== "",
      unpushed,
      reflogOnly,
      operationInProgress: operations.some(Boolean),
      worktreeRefs: worktreeRefs !== "",
      unrebuildableIgnored: await unrebuildableIgnored(worktree),
    },
  };
}
