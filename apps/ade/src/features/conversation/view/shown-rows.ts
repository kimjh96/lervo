import type { ConversationItem } from "@lervo/session-host-contract";
import { useMemo, useState } from "react";

import { itemsOver } from "../model/items-over";
import { showsNothing } from "../model/shown-items";

/**
 * Where the items a window shows begin. A row takes its marks from the kind of the nearest item before
 * it that shows, and its speaker line from who spoke last before it (`rowMarks`, `roomView`). So a
 * window with earlier history shows from just after its first item that settles both: every kind but a
 * notice has a speaker. What comes before is kept only as context. The rows shown then do not change
 * when the page before them lands; they did, and their words moved while the list held their tops in
 * place (2026-11-28). Only a notice still folds when that page holds an earlier one about the same
 * (`noticesOver`).
 *
 * What arrives after that item does not move this start, but for a later copy that repeats it
 * (`repeatedMessages`): it shows nothing then, so the next item settles the start. The start was the
 * owner's first message after the first item, so a message sent into a window of agents' work alone
 * took every row before it out of the list. They stayed out for as long as the window had earlier
 * history and no older message of the owner's (pli_bca061c1).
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

/** The items a window shows (`firstSettledRow`), and how many come before them. */
export function useShownItems(
  window: { readonly items: readonly ConversationItem[]; readonly hasEarlier: boolean },
  over: ReadonlySet<string>,
) {
  const { items, hasEarlier } = window;
  const behind = useMemo(
    () => firstSettledRow({ items, hasEarlier }, over),
    [items, hasEarlier, over],
  );
  const shown = useMemo(() => items.slice(behind), [items, behind]);
  return { behind, shown };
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
