import type { ConversationItem } from "@lervo/session-host-contract";
import { useState } from "react";

import { itemsOver } from "../../model/items-over";
import { showsNothing } from "../../model/shown-items";

/**
 * Where the items a window shows begin. A row takes its room from the kind of the nearest item before
 * it that shows, and its speaker line from who spoke last before it (`rowMarks`, `roomView`). So a
 * window with earlier history shows from just after its first item that settles both: every kind but a
 * notice has a speaker. What comes before is kept only as context, so what the page before them
 * brings leaves the rows shown as they are; it changed them once, and their words moved while the list
 * held their tops in place (2026-11-28).
 *
 * One row can still change there: a notice about a stop, or about work that went quiet, hides once the
 * page shows what it was about, and the row after it takes its room from what is then before it
 * (pli_b53d1081).
 *
 * What arrives after that item does not move this start. It was the owner's first message after the
 * first item, so a message sent into a window of agents' work alone took every row before it out of
 * the list, and the message went 657 px down as the next page landed (pli_6fb7a417). It still moves in
 * a window of notices alone, which has no such item until one arrives, and in one whose first reply a
 * later one repeats, since the first then shows nothing.
 *
 * A window with later history shows every item it holds: what the later page changes in its rows lands
 * below the reader, and the list keeps the reader's rows across the heights that change there
 * (`useConversationList`).
 */
export function firstSettledRow(
  window: { readonly items: readonly ConversationItem[]; readonly hasEarlier: boolean },
  over: ReadonlySet<string>,
): number {
  const { items, hasEarlier } = window;
  if (!hasEarlier || items.length < 2) return 0;
  const settles = items.findIndex(
    (item) => item.kind !== "lervo_notice" && !showsNothing(item, over),
  );
  return settles === -1 || settles === items.length - 1 ? 1 : settles + 1;
}

/**
 * The items that show nothing any more (`itemsOver`), each as long as the window holds it: found again
 * as the window changes, from what it found before.
 */
export function useOver(items: readonly ConversationItem[]): ReadonlySet<string> {
  const [found, setFound] = useState({ items, over: itemsOver(items, NONE_OVER) });
  if (found.items === items) return found.over;
  const over = itemsOver(items, found.over);
  setFound({ items, over });
  return over;
}

/** No item over. */
const NONE_OVER: ReadonlySet<string> = new Set();
