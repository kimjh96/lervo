// ADR-0716 section 3: the freshness check at a commit. Lervo's `pre-commit` hook runs it after the
// acknowledgement gate lets the commit run, and the provider pre-tool hook runs it for `git commit`
// where Lervo installed no `pre-commit` hook, such as a user-owned one (owner rule
// `rule_9e8793dd`). It never holds a commit: the agent reads the notice in its command output.
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { repositorySnapshotGitHead } from "@lervo/orchestrator";
import {
  checkDocumentFreshnessAtCommit,
  documentFreshnessUncheckedNotice,
  documentFreshnessUnreadMergeNotice,
  DOCUMENT_FRESHNESS_ANY_CHANGE_CHECKED,
  DOCUMENT_FRESHNESS_COMMIT_GATE_MS,
  type DocumentFreshnessMergeSides,
} from "@lervo/repository-knowledge";

import { commitPathsFailure } from "./commit-paths-failure.js";
import { inspectKnowledgeGitHooks } from "./knowledge-git-hooks.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { TERMINAL_HOOK_LIMITS } from "./terminal-hook-limits.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { resolveTerminalRoots, type TerminalRoots } from "./terminal-roots.js";

const run = promisify(execFile);

/**
 * Which paths a commit check reads. Lervo's `pre-commit` hook runs after Git staged what the commit
 * holds, so `staged` is exact there. A pre-tool hook runs before the command, so `git add -A &&
 * git commit` or `git commit -a` has not staged yet; `working_tree` counts every change the command
 * may commit, staged, unstaged, or untracked, and the notice says so.
 */
export type CommitPathScope = "staged" | "working_tree";

const COMMIT_PATHS_MAX_BUFFER = 8 * 1024 * 1024;
const UNTRACKED_PATHS = ["ls-files", "--others", "--exclude-standard", "-z"];

async function gitPaths(
  executionRoot: string,
  args: string[],
  timeoutMs: number,
): Promise<string[]> {
  const { stdout } = await run("git", args, {
    cwd: executionRoot,
    timeout: timeoutMs,
    maxBuffer: COMMIT_PATHS_MAX_BUFFER,
  });
  return stdout.split("\0").filter(Boolean);
}

/** Every path in scope, none left out; Git that cannot list them throws. */
export async function commitPaths(
  executionRoot: string,
  scope: CommitPathScope,
  timeoutMs: number = TERMINAL_HOOK_LIMITS.commitPaths,
): Promise<string[]> {
  if (scope === "staged")
    return gitPaths(
      executionRoot,
      ["diff", "--cached", "--name-only", "-z", "--no-renames"],
      timeoutMs,
    );
  const [tracked, untracked] = await Promise.all([
    gitPaths(executionRoot, ["diff", "HEAD", "--name-only", "-z", "--no-renames"], timeoutMs),
    gitPaths(executionRoot, UNTRACKED_PATHS, timeoutMs),
  ]);
  return [...new Set([...tracked, ...untracked])];
}

/** The commit a merge under way brings in, or null without one; Git that cannot tell throws. */
async function mergedRevision(executionRoot: string, timeoutMs: number): Promise<string | null> {
  try {
    const { stdout } = await run("git", ["rev-parse", "--quiet", "--verify", "MERGE_HEAD"], {
      cwd: executionRoot,
      timeout: timeoutMs,
    });
    return stdout.trim();
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return null;
    throw error;
  }
}

/** The exit codes of `git merge-tree` this check tells apart. */
const MERGE_TREE_EXIT = { conflicts: 1, unknownOption: 129 };

/** Why Git did not say what it makes of a merge by itself. */
type UnreadMerge = "merge_tree_timed_out" | "merge_tree_unsupported" | "merge_tree_failed";

function unreadMerge(error: { code?: unknown; killed?: unknown }): UnreadMerge {
  if (error.killed === true) return "merge_tree_timed_out";
  // Git before 2.38 has no `--write-tree`.
  if (error.code === MERGE_TREE_EXIT.unknownOption) return "merge_tree_unsupported";
  return "merge_tree_failed";
}

/**
 * What Git alone makes of merging `merged`, as the tree it would commit, conflict marks included,
 * or why it did not say.
 */
async function gitsOwnMerge(
  executionRoot: string,
  merged: string,
  timeoutMs: number,
): Promise<{ tree: string } | { unread: UnreadMerge }> {
  const args = ["merge-tree", "--write-tree", "--no-messages", "HEAD", merged];
  const options = {
    cwd: executionRoot,
    timeout: timeoutMs,
    maxBuffer: COMMIT_PATHS_MAX_BUFFER,
  };
  let stdout: string;
  try {
    ({ stdout } = await run("git", args, options));
  } catch (error) {
    const failure = error as { code?: unknown; killed?: unknown; stdout?: unknown };
    // A merge with conflicts names its tree all the same.
    if (failure.code !== MERGE_TREE_EXIT.conflicts || typeof failure.stdout !== "string")
      return { unread: unreadMerge(failure) };
    stdout = failure.stdout;
  }
  const tree = /^[0-9a-f]{40,64}(?=\n|$)/u.exec(stdout)?.[0];
  return tree === undefined ? { unread: "merge_tree_failed" } : { tree };
}

/**
 * The commit's paths, none left out, and how they divide between the sides of the merge it ends,
 * undefined when it ends none. All of it is read within `timeoutMs`. When Git does not say what it
 * merged by itself, no document counts as edited, so each is asked about, and `unread` says why.
 */
async function commitChange(
  executionRoot: string,
  scope: CommitPathScope,
  listed: Promise<readonly string[]>,
  timeoutMs: number,
): Promise<{
  paths: readonly string[];
  merge?: DocumentFreshnessMergeSides;
  unread?: UnreadMerge;
}> {
  const until = performance.now() + timeoutMs;
  const [paths, merged] = await Promise.all([listed, mergedRevision(executionRoot, timeoutMs)]);
  if (merged === null) return { paths };
  const left = () => Math.max(1, Math.floor(until - performance.now()));
  const cached = scope === "staged" ? ["--cached"] : [];
  const since = (revision: string) =>
    gitPaths(
      executionRoot,
      ["diff", ...cached, "--name-only", "-z", "--no-renames", revision],
      left(),
    );
  const [sinceMerged, gitsOwn, untracked] = await Promise.all([
    since(merged),
    gitsOwnMerge(executionRoot, merged, left()).then(async (own) =>
      "tree" in own ? { edited: await since(own.tree) } : own,
    ),
    scope === "staged" ? [] : gitPaths(executionRoot, UNTRACKED_PATHS, left()),
  ]);
  const writtenHere = [...new Set([...sinceMerged, ...untracked])];
  const here = new Set(writtenHere);
  return {
    paths,
    merge: {
      broughtIn: paths.filter((path) => !here.has(path)),
      writtenHere,
      editedHere: "unread" in gitsOwn ? [] : [...gitsOwn.edited, ...untracked],
    },
    ...("unread" in gitsOwn ? { unread: gitsOwn.unread } : {}),
  };
}

/**
 * The commit's freshness notice, or null when the commit makes no living document suspect. A
 * check that cannot run, including a path list Git could not produce, says so in one line and is
 * recorded as unchecked; it never reads as passed. With `until`, an instant on the `performance.now()`
 * clock, the path list, any HEAD read beside it, and the check share the time left before it. A
 * check with none left is recorded as `deadline_exceeded` with the start the caller already knows
 * and reads nothing itself, so a caller stopped at that instant has its miss on record.
 */
export async function freshnessNoticeAtCommit(input: {
  workingDirectory: string;
  now: Date;
  scope?: CommitPathScope;
  listPaths?: (
    executionRoot: string,
    scope: CommitPathScope,
    timeoutMs: number,
  ) => Promise<string[]>;
  /**
   * The commit HEAD was on when the caller's action began, answered within `timeoutMs`, or
   * undefined when it is not known by then; with none left it answers only what it already read.
   * A caller that may run past the commit reads it early, since HEAD moves with the commit.
   */
  startRevision?: ((timeoutMs: number) => Promise<string | undefined>) | undefined;
  until?: number | undefined;
  /** The working directory's roots when the caller already resolved them. */
  roots?: TerminalRoots | undefined;
}): Promise<string | null> {
  let roots: TerminalRoots;
  try {
    roots = input.roots ?? (await resolveTerminalRoots(input.workingDirectory));
  } catch {
    // Outside a Lervo repository no freshness check applies, so there is nothing to report.
    return null;
  }
  const scope = input.scope ?? "staged";
  try {
    const { evidenceRoot, executionRoot } = roots;
    const left = () => (input.until ?? Number.POSITIVE_INFINITY) - performance.now();
    // `execFile` refuses a timeout that is not a whole number, and `left()` rarely is one.
    const listing = Math.floor(Math.min(TERMINAL_HOOK_LIMITS.commitPaths, left()));
    // Only Git's own hook runs where the commit starts. Before a command, HEAD says nothing about
    // it: the command may switch branches first. A miss without a start is kept, never cleared.
    const readStart = async () => {
      if (scope !== "staged") return undefined;
      if (input.startRevision !== undefined) return input.startRevision(Math.max(0, listing));
      return listing <= 0
        ? undefined
        : repositorySnapshotGitHead(executionRoot, performance.now() + listing);
    };
    const [change, startRevision] = await Promise.all([
      listing <= 0
        ? ({ reasonCode: "deadline_exceeded" } as const)
        : commitChange(
            executionRoot,
            scope,
            (input.listPaths ?? commitPaths)(executionRoot, scope, listing),
            listing,
          ).catch(commitPathsFailure),
      readStart().catch(() => undefined),
    ]);
    const listed = "paths" in change ? change : null;
    const checked = await checkDocumentFreshnessAtCommit({
      root: executionRoot,
      stateRoot: evidenceRoot,
      stagedPaths: "paths" in change ? change.paths : change,
      merge: listed?.merge,
      startRevision,
      now: input.now,
      deadlineMs: Math.min(DOCUMENT_FRESHNESS_COMMIT_GATE_MS, left()),
      callerStep: listing <= 0 ? "before_check" : "staged_paths",
    });
    if (checked.notice === null || checked.status === "unchecked") return checked.notice;
    return [
      ...(scope === "staged" ? [] : [DOCUMENT_FRESHNESS_ANY_CHANGE_CHECKED]),
      checked.notice,
      ...(listed?.unread === undefined ? [] : [documentFreshnessUnreadMergeNotice(listed.unread)]),
    ].join("\n");
  } catch {
    return documentFreshnessUncheckedNotice("this commit", "store_unavailable");
  }
}

/** True when Lervo's own `pre-commit` hook runs in the checkout, so it is the commit point. */
export async function lervoCommitHookInstalled(workingDirectory: string): Promise<boolean> {
  try {
    const inspection = await inspectKnowledgeGitHooks(workingDirectory);
    if (inspection.state !== "hooks") return false;
    const commit = inspection.targets.find((target) => target.hook === "pre-commit");
    return commit?.action === "unchanged" || commit?.action === "update";
  } catch {
    return false;
  }
}

/** Kept back from the check's limit, so a check past it records itself as unchecked before then. */
const PROVIDER_HOOK_RECORD_MS = 250;

/**
 * The freshness context the pre-tool hook adds to a `git commit` call where Lervo's `pre-commit`
 * hook does not run; there the provider hook is the only commit point. Where it runs, the Git hook
 * prints the notice, and the pre-tool hook adds nothing so the agent is told once.
 */
export async function freshnessContextBeforeCommit(input: {
  workingDirectory: string;
  calls: readonly TerminalKnowledgeCall[];
  now: Date;
}): Promise<string | null> {
  if (!input.calls.some((call) => call.kind === "action" && call.action === "commit")) return null;
  const deadline = performance.now() + TERMINAL_HOOK_LIMITS.commitFreshness;
  return withinTerminalDeadline(deadline, "commit_freshness", async () =>
    (await lervoCommitHookInstalled(input.workingDirectory))
      ? null
      : freshnessNoticeAtCommit({
          ...input,
          scope: "working_tree",
          until: deadline - PROVIDER_HOOK_RECORD_MS,
        }),
  ).catch(() => documentFreshnessUncheckedNotice("this commit", "deadline_exceeded"));
}
