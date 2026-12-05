// ADR-0716 section 3: the freshness check at a commit. Lervo's `pre-commit` hook runs it after the
// acknowledgement gate lets the commit run, and the provider pre-tool hook runs it for `git commit`
// where Lervo installed no `pre-commit` hook, such as a user-owned one (owner rule
// `rule_9e8793dd`). It never holds a commit: the agent reads the notice in its command output.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  checkDocumentFreshnessAtCommit,
  documentFreshnessUncheckedNotice,
} from "@lervo/repository-knowledge";

import { inspectKnowledgeGitHooks } from "./knowledge-git-hooks.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

const run = promisify(execFile);

/**
 * Which paths a commit check reads. Lervo's `pre-commit` hook runs after Git staged what the commit
 * holds, so `staged` is exact there. A pre-tool hook runs before the command, so `git add -A &&
 * git commit` or `git commit -a` has not staged yet; `working_tree` counts every change the command
 * may commit, staged, unstaged, or untracked, and the notice says so.
 */
export type CommitPathScope = "staged" | "working_tree";

const COMMIT_PATHS_TIMEOUT_MS = 1_000;
const COMMIT_PATHS_MAX_BUFFER = 8 * 1024 * 1024;

async function gitPaths(executionRoot: string, args: string[]): Promise<string[]> {
  const { stdout } = await run("git", args, {
    cwd: executionRoot,
    timeout: COMMIT_PATHS_TIMEOUT_MS,
    maxBuffer: COMMIT_PATHS_MAX_BUFFER,
  });
  return stdout.split("\0").filter(Boolean);
}

/** Every path in scope, none left out; Git that cannot list them throws. */
export async function commitPaths(
  executionRoot: string,
  scope: CommitPathScope,
): Promise<string[]> {
  if (scope === "staged")
    return gitPaths(executionRoot, ["diff", "--cached", "--name-only", "-z", "--no-renames"]);
  const [tracked, untracked] = await Promise.all([
    gitPaths(executionRoot, ["diff", "HEAD", "--name-only", "-z", "--no-renames"]),
    gitPaths(executionRoot, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  return [...new Set([...tracked, ...untracked])];
}

/**
 * The commit's freshness notice, or null when the commit makes no living document suspect. A
 * check that cannot run, including a path list Git could not produce, says so in one line and is
 * recorded as unchecked; it never reads as passed.
 */
export async function freshnessNoticeAtCommit(input: {
  workingDirectory: string;
  now: Date;
  scope?: CommitPathScope;
  listPaths?: (executionRoot: string, scope: CommitPathScope) => Promise<string[]>;
}): Promise<string | null> {
  let roots: Awaited<ReturnType<typeof resolveTerminalRoots>>;
  try {
    roots = await resolveTerminalRoots(input.workingDirectory);
  } catch {
    // Outside a Lervo repository no freshness check applies, so there is nothing to report.
    return null;
  }
  const scope = input.scope ?? "staged";
  try {
    const { evidenceRoot, executionRoot } = roots;
    const paths = await (input.listPaths ?? commitPaths)(executionRoot, scope).catch(() => null);
    const checked = await checkDocumentFreshnessAtCommit({
      root: executionRoot,
      stateRoot: evidenceRoot,
      stagedPaths: paths,
      now: input.now,
    });
    if (checked.notice === null || scope === "staged" || checked.status === "unchecked")
      return checked.notice;
    return `Lervo checked every change this command may commit, staged or not.\n${checked.notice}`;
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

/** The provider hook's own bound for the check, inside the knowledge hook's provider timeout. */
const PROVIDER_HOOK_FRESHNESS_MS = 1500;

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
  if (await lervoCommitHookInstalled(input.workingDirectory)) return null;
  return withinTerminalDeadline(
    performance.now() + PROVIDER_HOOK_FRESHNESS_MS,
    "commit_freshness",
    () => freshnessNoticeAtCommit({ ...input, scope: "working_tree" }),
  ).catch(() => documentFreshnessUncheckedNotice("this commit", "deadline_exceeded"));
}
