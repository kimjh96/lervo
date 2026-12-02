// What becomes of a finished conversation's worktree (ADR-0700): it goes, it is left, or it keeps the
// conversation open. Only two things are certain: what Git holds, and a directory the tool that made
// it marked as its own. A name says nothing. It only reads, and it asks no remote.
import { access, open, readdir } from "node:fs/promises";
import { resolve } from "node:path";

import type { ConversationKeptReasonV1 } from "@lervo/application-contract";

import { runGit } from "./workspace-base-git.js";

export type WorktreeState =
  | { readonly kind: "remove" }
  /** Finished, but something in it may be the only copy: the conversation closes, the folder stays. */
  | { readonly kind: "leave"; readonly reason: ConversationKeptReasonV1 }
  /** Not finished, or not known to be: the conversation stays open. */
  | { readonly kind: "open"; readonly reason: ConversationKeptReasonV1 };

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
/** The signature a cache directory's tag starts with (bford.info/cachedir). */
const CACHE_SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";
/** What an installer writes at the top of the `node_modules` it made. */
const INSTALLER_MARKS = [
  ".modules.yaml",
  ".package-lock.json",
  ".yarn-integrity",
  ".yarn-state.yml",
];
/** Entries one look into a marked directory reads; past this, it is not known. */
const MAXIMUM_ENTRIES = 1_000_000;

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

/** Whether any of `commits` is reachable from no branch and no remote; true when Git cannot say. */
async function onlyInReflog(worktree: string, commits: readonly string[]): Promise<boolean> {
  if (commits.length === 0) return false;
  const found = await runGit(worktree, [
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

async function tagged(directory: string): Promise<boolean> {
  const file = await open(resolve(directory, "CACHEDIR.TAG")).catch(() => null);
  if (file === null) return false;
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(64), 0, 64, 0);
    return buffer.subarray(0, bytesRead).toString("utf8").startsWith(CACHE_SIGNATURE);
  } finally {
    await file.close();
  }
}

/** Whether the directory holds no other repository, as far as the bound allows to say. */
async function holdsNoRepository(directory: string): Promise<boolean> {
  const left = [directory];
  let seen = 0;
  for (let next = left.pop(); next !== undefined; next = left.pop())
    for (const entry of await readdir(next, { withFileTypes: true })) {
      seen += 1;
      if (entry.name === ".git" || seen > MAXIMUM_ENTRIES) return false;
      // A link is only removed itself; where it leads stays.
      if (entry.isDirectory()) left.push(resolve(next, entry.name));
    }
  return true;
}

/** Whether the tool that made a directory Git ignores marked it as one it makes again. */
async function markedByItsTool(
  worktree: string,
  path: string,
  tracked: ReadonlySet<string>,
): Promise<boolean> {
  const directory = resolve(worktree, path);
  const parts = path.split("/").filter((part) => part !== "");
  const manifest = [...parts.slice(0, -1), "package.json"].join("/");
  const installed =
    parts.at(-1) === "node_modules" &&
    tracked.has(manifest) &&
    (await readdir(directory)).some((entry) => INSTALLER_MARKS.includes(entry));
  return (installed || (await tagged(directory))) && holdsNoRepository(directory);
}

/** Whether the worktree holds something Git ignores that its tool did not mark. */
async function holdsUnmarkedIgnored(worktree: string): Promise<boolean> {
  const tracked = new Set(await listed(worktree, "--cached"));
  const ignored = ["--others", "--ignored", "--exclude-standard", "--directory"];
  for (const entry of await listed(worktree, ...ignored))
    if (!(await markedByItsTool(worktree, entry, tracked))) return true;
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

/** Whether work is still going on in the worktree, or that could not be told. */
async function unfinished(worktree: string): Promise<ConversationKeptReasonV1 | null> {
  // No setting of the repository may hide a change here.
  const plain = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"];
  const status = ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"];
  if ((await runGit(worktree, [...plain, ...status])) !== "") return "uncommitted_changes";
  const gitDirectory = await runGit(worktree, ["rev-parse", "--absolute-git-dir"]);
  const operations = await Promise.all(
    OPERATIONS.map((name) => exists(resolve(gitDirectory, name))),
  );
  return operations.some(Boolean) ? "operation_in_progress" : null;
}

/** The first thing in the worktree that may be the only copy. */
async function uncertain(worktree: string): Promise<ConversationKeptReasonV1 | null> {
  if (await holdsHiddenChange(worktree)) return "hidden_changes";
  // A submodule has commits, changes, and stashes of its own, which nothing here looks into.
  if ((await listed(worktree, "--stage")).some((entry) => entry.startsWith("160000 ")))
    return "not_checked";
  const left = await leftBehind(worktree);
  // A reflog that does not read may hold the only reference to a commit.
  if (left === null) return "not_checked";
  const head = await runGit(worktree, ["rev-parse", "HEAD"]);
  if (await onlyInReflog(worktree, [head, ...left])) return "reflog_only_commits";
  if ((await runGit(worktree, ["for-each-ref", "--count=1", "refs/worktree/"])) !== "")
    return "worktree_refs";
  return (await holdsUnmarkedIgnored(worktree)) ? "ignored_files" : null;
}

/** What becomes of the worktree now; what cannot be told never removes anything. */
export async function worktreeState(worktree: string): Promise<WorktreeState> {
  const open = await unfinished(worktree).catch(() => "not_checked" as const);
  if (open !== null) return { kind: "open", reason: open };
  const leave = await uncertain(worktree).catch(() => "not_checked" as const);
  return leave === null ? { kind: "remove" } : { kind: "leave", reason: leave };
}
