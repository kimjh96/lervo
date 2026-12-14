import type { ConversationItem } from "@lervo/session-host-contract";

import { estimatedRowHeight } from "./row-estimate";

/** An item the window dropped below the reader, and the height its row had. */
export interface DroppedRow {
  readonly itemId: string;
  readonly size: number;
}

/**
 * The items `items` no longer holds below its last one, nearest first: those `shown` held after
 * that item, and those dropped before (`dropped`) that have not come back. A window whose last
 * item `shown` never held is another place in the conversation and drops nothing new.
 */
export function droppedBelow(
  shown: readonly ConversationItem[],
  items: readonly ConversationItem[],
  dropped: readonly DroppedRow[],
  sizeOf: (item: ConversationItem) => number,
): readonly DroppedRow[] {
  const held = new Set(items.map((item) => item.itemId));
  const last = items.at(-1);
  const from = last === undefined ? -1 : shown.findIndex((item) => item.itemId === last.itemId);
  const fresh =
    from === -1
      ? []
      : shown
          .slice(from + 1)
          .filter((item) => !held.has(item.itemId))
          .map((item) => ({ itemId: item.itemId, size: sizeOf(item) }));
  return [...fresh, ...dropped.filter((row) => !held.has(row.itemId))];
}

/**
 * The room the list keeps under its rows for the newest items the window dropped below the
 * reader (ADE motion, "Following the stream").
 *
 * The window keeps a bounded number of items, so an earlier page that passes the bound drops the
 * newest page, below the reader. The list lays out from its end, so the browser keeps the view's
 * distance from the end: rows that leave below the view would move every row above them, the
 * reader's too. Each dropped row leaves its height as room instead, and each row that comes back
 * with a later page takes its room again at the same height, which the list knows by its item. The
 * distance from the end then never changes, and the reader's rows stand still. A window that
 * reaches the live end again keeps no room. A row's height is the one the list knows by its item
 * (`measuredBy`), or its estimate before the list measures any.
 */
export function droppedRoom(): {
  room: (items: readonly ConversationItem[], hasLater: boolean) => number;
  measuredBy: (sizeOf: (item: ConversationItem) => number | undefined) => void;
} {
  let shown: readonly ConversationItem[] = [];
  let dropped: readonly DroppedRow[] = [];
  let measured: (item: ConversationItem) => number | undefined = () => undefined;
  const sizeOf = (item: ConversationItem) => measured(item) ?? estimatedRowHeight(item);
  return {
    room: (items, hasLater) => {
      if (items !== shown) {
        dropped = hasLater ? droppedBelow(shown, items, dropped, sizeOf) : [];
        shown = items;
      }
      return dropped.reduce((sum, row) => sum + row.size, 0);
    },
    measuredBy: (next) => {
      measured = next;
    },
  };
}
