// Where Lervo installed no Git hook (ADR-0687, delivery, "Lervo Git hooks"; owner rule
// `rule_9e8793dd03de606e27251917`): a hook of the user's at the path, or a `core.hooksPath` Lervo
// does not own. The attention report names each, with what goes uncaptured; nothing is the owner's
// to do, and Lervo never moves or wraps the user's hook.
import type { GitHookSkippedUserOwnedAttentionItemV1 } from "@lervo/application-contract";

import { inspectKnowledgeGitHooks, KNOWLEDGE_GIT_HOOKS } from "./knowledge-git-hooks.js";

export interface SkippedKnowledgeGitHook {
  hook: GitHookSkippedUserOwnedAttentionItemV1["hook"];
  path: string;
  reason: GitHookSkippedUserOwnedAttentionItemV1["reason"];
}

/** The repository's hook paths Lervo left to the user; none when Git cannot say where they are. */
export async function readSkippedKnowledgeGitHooks(
  repositoryRoot: string,
): Promise<SkippedKnowledgeGitHook[]> {
  try {
    const inspection = await inspectKnowledgeGitHooks(repositoryRoot);
    if (inspection.state === "foreign_hooks_path")
      return KNOWLEDGE_GIT_HOOKS.map((hook) => ({
        hook,
        path: inspection.directory,
        reason: "foreign_hooks_path",
      }));
    if (inspection.state !== "hooks") return [];
    return inspection.targets
      .filter((target) => target.action === "skipped_user_owned")
      .map((target) => ({ hook: target.hook, path: target.path, reason: "user_owned_hook" }));
  } catch {
    return [];
  }
}

export function skippedGitHookAttentionItems(
  skipped: readonly SkippedKnowledgeGitHook[] | null | undefined,
): GitHookSkippedUserOwnedAttentionItemV1[] {
  return (skipped ?? []).map(({ hook, path, reason }) => {
    const action = hook === "pre-commit" ? "commit" : "push";
    const where =
      reason === "user_owned_hook"
        ? `${path} is a hook of yours, so Lervo installed no ${hook} hook and left yours as it is.`
        : `core.hooksPath names ${path}, which Lervo does not own, so Lervo installed no ${hook} hook there.`;
    return {
      schemaVersion: 1,
      kind: "git_hook_skipped_user_owned",
      itemId: `git_hook_skipped_user_owned_${hook}`,
      state: "observed",
      hook,
      path,
      reason,
      actionOwner: "unassigned",
      requiresUserAction: false,
      blocking: false,
      instruction: `${where} A person's ${action} in this repository stays unrecorded, and an agent session's ${action} is held only where its provider hook runs. Nothing needs doing.`,
    };
  });
}
