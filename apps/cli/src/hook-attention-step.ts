// Attribution for attention items a hook observed: a Git hook that did not run, or a provider or
// knowledge hook that refused or missed. Nothing in them waits on the owner.
import type { OperatingAttentionItemV1 } from "@lervo/application-contract";

/**
 * What a hook refused, missed, or could not run as: nothing waits on the owner, since each hook
 * already held the agent or told the session what it delivered.
 */
export function hookStep(
  item: Extract<
    OperatingAttentionItemV1,
    {
      kind:
        | "git_hook_skipped_user_owned"
        | "git_push_verify_skipped"
        | "gh_pr_merge_release_held"
        | "repository_rule_set_missed";
    }
  >,
) {
  // ADR-0712: the provider hook refused each merge before it ran; only who tried is shown.
  if (item.kind === "gh_pr_merge_release_held")
    return {
      actor: "provider hook",
      waitingSince: item.since,
      recommendation: "None: merge again once the release is tagged",
    };
  // ADR-0719: each miss delivered the whole set or said so; the next hook rebuilds it.
  if (item.kind === "repository_rule_set_missed")
    return {
      actor: "knowledge hook",
      waitingSince: item.since,
      recommendation: "None: the next hook rebuilds the set from the store",
    };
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
