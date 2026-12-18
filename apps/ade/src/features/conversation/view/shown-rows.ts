import type { ConversationItem } from "@lervo/session-host-contract";
import { useMemo, useState } from "react";

import { itemsOver } from "../model/items-over";
import { showsNothing } from "../model/shown-items";

/**
 * The items a window shows. A row depends on the items before it: its spacing and speaker line on
 * the one just before, and a turn's closing line on the turn's first message. So a window with
 * earlier history shows from its first whole turn, and keeps what comes before only as context.
 * The rows shown then never change when the page before them lands; they did, and their words
 * moved while the list held their tops in place (2026-11-28). A window with later history shows
 * every item it holds: what the later page changes in its rows lands below the reader, and the
 * list keeps the reader's rows across the heights that change there (`useConversationList`).
 */
export function useShownItems(window: {
  items: readonly ConversationItem[];
  hasEarlier: boolean;
  hasLater: boolean;
}) {
  const behind = useMemo(() => {
    if (!window.hasEarlier || window.items.length < 2) return 0;
    const turn = window.items.findIndex((item, index) => index > 0 && item.kind === "user_message");
    return turn === -1 ? 1 : turn;
  }, [window.items, window.hasEarlier]);
  const shown = useMemo(() => window.items.slice(behind), [window.items, behind]);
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

/**
 * The item of the row that ends the conversation, or null while later items are still to load: its
 * last row that shows something. A turn's end mark or the core's backed names after a reply draw
 * nothing, so the reply before them is the end; marking the mark left the reply's 14 px below it
 * and the line 34 px under the reply (Orin on #1394). While the list holds what it shows for the
 * reader (`useHeldWindow`), the end stays at the row it was: the row leaves its room below to the
 * dock, and room that changed below the reader moved their rows, as when a reconnect leaves later
 * pages after a reader who reads back.
 */
export function useEndRow(
  shown: readonly ConversationItem[],
  over: ReadonlySet<string>,
  hasLater: boolean,
  holding: boolean,
): string | null {
  const end = useMemo(
    () => (hasLater ? null : (shown.findLast((item) => !showsNothing(item, over))?.itemId ?? null)),
    [shown, over, hasLater],
  );
  const [held, setHeld] = useState(end);
  if (!holding && held !== end) setHeld(end);
  return holding ? held : end;
}
