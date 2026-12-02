// Items the conversation records but does not show (Lervo ADE patterns, "A compaction").
import type { ConversationItem } from "@lervo/session-host-contract";

/**
 * Whether `item` shows nothing in the conversation. A compaction is the core's record, and the
 * working line says "Compacting" while it runs; as a divider it read as a message about the
 * conversation rather than part of it (owner, 2026-12-02).
 */
export const showsNothing = (item: ConversationItem): boolean =>
  item.kind === "lervo_notice" && item.code === "context_compacted";

/**
 * The kind of the nearest item before `index` that shows, which sets the room above an item: a
 * reply after a run of tools keeps the room it keeps after any run, even with a compaction between
 * them, and a compaction inside a run leaves it one run (Mira, #942).
 */
export function followedKind(
  items: readonly ConversationItem[],
  index: number,
): ConversationItem["kind"] | undefined {
  for (let before = index - 1; before >= 0; before -= 1) {
    const item = items[before];
    if (item !== undefined && !showsNothing(item)) return item.kind;
  }
  return undefined;
}
