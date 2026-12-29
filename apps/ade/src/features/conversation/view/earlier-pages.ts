import type { ConversationItem } from "@lervo/session-host-contract";
import { useState } from "react";

/** What a list showed as its first row last changed, and how many times history landed before it. */
export interface EarlierPages {
  readonly shown: readonly ConversationItem[];
  readonly landed: number;
}

/**
 * The count for what a list shows now. History landed when a new row stands before those that were
 * shown, also when the first of them leaves in the same render, as one agent's oldest item does while
 * another agent's earlier page lands. A first row that only leaves is not counted: a full window drops
 * its oldest item for each one that arrives, and nothing was read back.
 */
export function earlierPages(
  known: EarlierPages,
  shown: readonly ConversationItem[],
): EarlierPages {
  if (shown[0]?.itemId === known.shown[0]?.itemId) return known;
  const before = new Set(known.shown.map(({ itemId }) => itemId));
  const stays = shown.findIndex(({ itemId }) => before.has(itemId));
  return { shown, landed: known.landed + (stays > 0 ? 1 : 0) };
}

/** The count that what shows at once with a page of history starts again by (`SpeakerPlace`). */
export function useEarlierPages(shown: readonly ConversationItem[]): number {
  const [known, setKnown] = useState<EarlierPages>({ shown, landed: 0 });
  const pages = earlierPages(known, shown);
  if (pages !== known) setKnown(pages);
  return pages.landed;
}
