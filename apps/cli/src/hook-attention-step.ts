// Attribution for attention items about hooks: a Git hook that did not run, a provider or knowledge
// hook that refused or missed, or an old hook in a linked worktree. Nothing in them waits on the owner.
import type { OperatingAttentionItemV1 } from "@lervo/application-contract";

import { hookDeliveryStep } from "./hook-delivery-attention.js";
import { linkedWorktreeHookStep } from "./linked-worktree-hook-attention.js";

/**
 * What a hook refused, missed, or could not run as, or is too old to do: nothing waits on the owner, since each hook
 * already held the agent or told the session what it delivered.
 */
export function hookStep(
  item: Extract<
    OperatingAttentionItemV1,
    {
      kind:
        | "git_hook_skipped_user_owned"
        | "git_push_verify_skipped"
        | "repository_rule_set_missed"
        | "hook_delivery_unfinished"
        | "linked_worktree_hooks_outdated";
    }
  >,
) {
  if (item.kind === "linked_worktree_hooks_outdated") return linkedWorktreeHookStep(item);
  // ADR-0719: each miss delivered the whole set or said so; the next hook rebuilds it.
  if (item.kind === "repository_rule_set_missed")
    return {
      actor: "knowledge hook",
      waitingSince: item.since,
      recommendation: "None: the next hook rebuilds the set from the store",
    };
  if (item.kind === "hook_delivery_unfinished") return hookDeliveryStep(item);
  // ADR-0704: the provider hook refused each push before it ran; only who tried is shown.
  if (item.kind === "git_push_verify_skipped")
    return {
      actor: "provider hook",
      waitingSince: item.since,
      recommendation: "None: push again without skipping Git's hooks",
    };
  // ADR-0687: the user's hook stays; Lervo relies on the provider hook there and records the gap.
  return {
    actor: "repository upgrade",
    waitingSince: null,
    recommendation: `Leave ${item.path} as it is; a person's ${item.hook === "pre-commit" ? "commits" : "pushes"} there stay unrecorded, and the provider hook still holds an agent session's`,
  };
}
