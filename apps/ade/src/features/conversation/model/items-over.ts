import type { ConversationItem } from "@lervo/session-host-contract";

import { noticesOver } from "./notices-over";
import { repeatedMessages } from "./repeated-messages";

/**
 * The items of `items` that show nothing any more: the notices that are over, the messages a later
 * copy repeats, and each item of `items` that `before` already found so. A later item ends both, and
 * the conversation only grows, so an item once over stays over. A window that drops the later items
 * that ended one, as for an earlier page the reader reads (`applyPage`), would show it again.
 */
export function itemsOver(
  items: readonly ConversationItem[],
  before: ReadonlySet<string>,
): ReadonlySet<string> {
  const over = new Set([...noticesOver(items), ...repeatedMessages(items)]);
  if (before.size === 0) return over;
  for (const item of items) if (before.has(item.itemId)) over.add(item.itemId);
  return over;
}
