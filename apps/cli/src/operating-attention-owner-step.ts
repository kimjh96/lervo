import type { OperatingAttentionItemV1 } from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";

import { ATTENTION_COMMAND } from "./attention-inspect-commands.js";
import { CLI_RESIDENT_LABEL } from "./cli-resident-attention.js";
import { sessionBlockStep } from "./session-block-attention.js";

/**
 * The owner's own step for an item Lervo must not resolve itself: Lervo never deletes the owner's
 * file, stops the owner's process, or upgrades the owner's provider CLI. A session block that is
 * only long is the agents' to shorten, and one a probe could not check is asked again (ADR-0728).
 */
export function ownerStep(
  item: Extract<
    OperatingAttentionItemV1,
    {
      kind:
        | "git_index_lock_stale"
        | "knowledge_save_kept"
        | "agent_memory_unattributed"
        | "workspace_worktree_foreign"
        | "cli_resident_stale"
        | "session_block_large"
        | "session_block_unsupported"
        | "session_block_unchecked";
    }
  >,
) {
  if (
    item.kind === "session_block_large" ||
    item.kind === "session_block_unsupported" ||
    item.kind === "session_block_unchecked"
  )
    return sessionBlockStep(item);
  if (item.kind === "workspace_worktree_foreign")
    return {
      // The directory may hold an agent's work, so Lervo neither removes it nor works around it.
      actor: "owner",
      consequence: "owner_host_file",
      waitingSince: null,
      recommendation: `Restore ${item.path} as a worktree of the repository, or move it away`,
      inspectCommand: ATTENTION_COMMAND,
    };
  if (item.kind === "knowledge_save_kept")
    return {
      // Only the person knows which of their two texts they need.
      actor: "owner",
      consequence: "owner_repository_file",
      waitingSince: item.since,
      recommendation: `Compare ${item.path} with ${item.savedPath}, keep what you need, then delete the kept file`,
      inspectCommand: ATTENTION_COMMAND,
    };
  // ADR-0693: a hook cannot repair the host's launch records; only the owner can look at them.
  if (item.kind === "agent_memory_unattributed")
    return item.recoveredAt === null
      ? {
          actor: "owner",
          consequence: "owner_host_file",
          waitingSince: item.since,
          recommendation: messageText("attention.agentMemoryUnattributed.unreadableNext"),
          inspectCommand: ATTENTION_COMMAND,
        }
      : {
          // Recovered: nothing brings the lost memory back, so the item only tells what was lost.
          actor: "agent memory",
          consequence: null,
          waitingSince: item.recoveredAt,
          recommendation: messageText("attention.agentMemoryUnattributed.recoveredNext", {
            deliveries: item.deliveries,
          }),
          inspectCommand: ATTENTION_COMMAND,
        };
  return item.kind === "git_index_lock_stale"
    ? {
        actor: "owner",
        consequence: "owner_repository_file",
        waitingSince: item.since,
        recommendation: `Remove the stale Git index lock ${item.path}`,
        inspectCommand: "lervo upgrade",
      }
    : {
        // ADR-0685: the resident hosts the owner's work, so only the owner chooses when it restarts.
        actor: "owner",
        consequence: "owner_process",
        waitingSince: item.since,
        recommendation: `Restart ${CLI_RESIDENT_LABEL[item.resident]} (pid ${item.processId}) when you choose`,
        inspectCommand: ATTENTION_COMMAND,
      };
}
