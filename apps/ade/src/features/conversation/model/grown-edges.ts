import type { ConversationItem } from "@lervo/session-host-contract";

/**
 * The edges at which `after` adds items that `before` did not hold: a page that lands adds them at
 * its own edge, and the window that drops items for it adds none at the other.
 */
export function grownEdges(
  before: readonly ConversationItem[],
  after: readonly ConversationItem[],
): { readonly earlier: boolean; readonly later: boolean } {
  const held = (itemId: string) => before.some((item) => item.itemId === itemId);
  const first = after[0]?.itemId;
  const last = after.at(-1)?.itemId;
  return {
    earlier: first !== undefined && !held(first),
    later: last !== undefined && !held(last),
  };
}
