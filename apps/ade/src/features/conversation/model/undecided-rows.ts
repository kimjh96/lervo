// Where the rows a window shows stop being decided by what it holds (ADE motion, "Following the
// stream"): a row that a later item can still change waits until that item lands.
import type { ConversationItem } from "@lervo/session-host-contract";

import { stillGoing } from "./notices-over";
import { stillRepeatable } from "./repeated-messages";
import { undecidedLineFrom } from "./turns";

/**
 * The index of the first item whose row the items after `items` can still change: a turn's line
 * that ends or goes on by what follows (`undecidedLineFrom`), a message a later copy can still
 * repeat (`stillRepeatable`), or a notice a later item can still end (`stillGoing`). Such a row
 * would gain or give back space when the later page lands, below the reader, and the list lays out
 * from its end, so every row above it would move, the reader's too (Bora on #1678). Every item
 * before it shows the same whatever follows; `items.length` when none.
 */
export function undecidedFrom(items: readonly ConversationItem[]): number {
  const open = new Set([...stillRepeatable(items), ...stillGoing(items)]);
  const changes = items.findIndex((item) => open.has(item.itemId));
  return Math.min(undecidedLineFrom(items), changes === -1 ? items.length : changes);
}
