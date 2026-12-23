import type { ConversationItem } from "@lervo/session-host-contract";
import { useState } from "react";

import { itemsOver } from "../model/items-over";

/**
 * Where the items a window shows begin. A row depends on the items before it: its spacing and speaker line on
 * the one just before, and a turn's closing line on the turn's first message. So a window with
 * earlier history shows from its first whole turn, and keeps what comes before only as context.
 * The rows shown then never change when the page before them lands; they did, and their words
 * moved while the list held their tops in place (2026-11-28). A window with later history shows
 * every item it holds: what the later page changes in its rows lands below the reader, and the
 * list keeps the reader's rows across the heights that change there (`useConversationList`).
 */
export function firstWholeTurn(window: {
  readonly items: readonly ConversationItem[];
  readonly hasEarlier: boolean;
}): number {
  if (!window.hasEarlier || window.items.length < 2) return 0;
  const turn = window.items.findIndex((item, index) => index > 0 && item.kind === "user_message");
  return turn === -1 ? 1 : turn;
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
