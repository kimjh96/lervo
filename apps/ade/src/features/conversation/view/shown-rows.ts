import type { ConversationItem } from "@lervo/session-host-contract";
import { useMemo } from "react";

import { noticesOver } from "../model/notices-over";
import { repeatedMessages } from "../model/repeated-messages";
import { showsNothing } from "../model/shown-items";
import { undecidedFrom } from "../model/undecided-rows";

/**
 * The items a window shows. A row depends on the items before it: its spacing and speaker line on
 * the one just before, and a turn's closing line on the turn's first message. So a window with
 * earlier history shows from its first whole turn, and keeps what comes before only as context.
 * The rows shown then never change when the page before them lands; they did, and their words
 * moved while the virtualizer held their tops in place (2026-11-28). A turn's closing line also
 * depends on what follows its last item, so a window with later history shows only the items whose
 * row is decided (`undecidedFrom`), its turn line and whether it still shows, and keeps the rest as
 * context. The list lays out from its end, so a line that opened on the last row as the later page
 * landed moved every row above it, the reader's too, by the line's 31.5 px (pli_39f42f88).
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
  const ahead = useMemo(
    () => (window.hasLater ? undecidedFrom(window.items) : window.items.length),
    [window.items, window.hasLater],
  );
  const shown = useMemo(
    () => window.items.slice(behind, Math.max(ahead, behind + 1)),
    [window.items, behind, ahead],
  );
  return { behind, shown };
}

/** The notices that are over and the messages a later copy repeats: they show nothing any more. */
export function useOver(items: readonly ConversationItem[]): ReadonlySet<string> {
  return useMemo(() => new Set([...noticesOver(items), ...repeatedMessages(items)]), [items]);
}

/**
 * The index of the row that ends the conversation, or -1 while later items are still to load: its
 * last row that shows something. A turn's end mark or the core's backed names after a reply draw
 * nothing, so the reply before them is the end; marking the mark left the reply's 14 px below it
 * and the line 34 px under the reply (Orin on #1394).
 */
export function useEndRow(
  shown: readonly ConversationItem[],
  over: ReadonlySet<string>,
  hasLater: boolean,
): number {
  return useMemo(
    () => (hasLater ? -1 : shown.findLastIndex((item) => !showsNothing(item, over))),
    [shown, over, hasLater],
  );
}
