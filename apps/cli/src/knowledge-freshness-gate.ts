// ADR-0716 section 3: the freshness check at a commit. Lervo's `pre-commit` hook runs it after the
// acknowledgement gate lets the commit run, and the provider pre-tool hook runs it for `git commit`
// where Lervo installed no `pre-commit` hook, such as a user-owned one (owner rule
// `rule_9e8793dd`). It never holds a commit: the agent reads the notice in its command output.
import {
  checkDocumentFreshnessAtCommit,
  documentFreshnessUncheckedNotice,
} from "@lervo/repository-knowledge";

import { knowledgeStagedPaths } from "./knowledge-action-gate.js";
import { inspectKnowledgeGitHooks } from "./knowledge-git-hooks.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/**
 * The commit's freshness notice, or null when the commit makes no living document suspect. A
 * check that cannot run says so in one line; it never reads as passed.
 */
export async function freshnessNoticeAtCommit(input: {
  workingDirectory: string;
  now: Date;
}): Promise<string | null> {
  let roots: Awaited<ReturnType<typeof resolveTerminalRoots>>;
  try {
    roots = await resolveTerminalRoots(input.workingDirectory);
  } catch {
    // Outside a Lervo repository no freshness check applies, so there is nothing to report.
    return null;
  }
  try {
    const { evidenceRoot, executionRoot } = roots;
    const checked = await checkDocumentFreshnessAtCommit({
      root: executionRoot,
      stateRoot: evidenceRoot,
      stagedPaths: await knowledgeStagedPaths(executionRoot),
      now: input.now,
    });
    return checked.notice;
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
  return withinTerminalDeadline(performance.now() + PROVIDER_HOOK_FRESHNESS_MS, () =>
    freshnessNoticeAtCommit(input),
  ).catch(() => documentFreshnessUncheckedNotice("this commit", "deadline_exceeded"));
}
