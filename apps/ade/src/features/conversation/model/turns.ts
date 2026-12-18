import type { ConversationItem } from "@lervo/session-host-contract";

/**
 * The replies sent at or after `since` that the agent has not answered yet: Claude Code reads a
 * reply sent during a turn between the turn's steps, so a reply waits until the agent's next item.
 */
export function queuedReplies(
  items: readonly ConversationItem[],
  since: number | null,
): ReadonlySet<string> {
  const waiting = new Set<string>();
  if (since === null) return waiting;
  for (const item of items) {
    if (item.kind === "user_message") {
      if (item.createdAtMs >= since) waiting.add(item.itemId);
    } else if (item.kind !== "lervo_notice") waiting.clear();
  }
  return waiting;
}
