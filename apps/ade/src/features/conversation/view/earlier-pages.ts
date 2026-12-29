import type { ConversationItem } from "@lervo/session-host-contract";
import { useState } from "react";

/** The first row a list shows, and how many times history landed before the first one known. */
export interface EarlierPages {
  readonly first: string | undefined;
  readonly landed: number;
}

/**
 * The count for what a list shows now. History landed when an item stands before the first one known.
 * A first row that only leaves is not counted: a full window drops its oldest item for each one that
 * arrives, and nothing was read back.
 */
export function earlierPages(
  known: EarlierPages,
  shown: readonly ConversationItem[],
): EarlierPages {
  const first = shown[0]?.itemId;
  if (first === known.first) return known;
  const landed = shown.some(({ itemId }) => itemId === known.first);
  return { first, landed: known.landed + (landed ? 1 : 0) };
}

/** The count that what shows at once with a page of history starts again by (`SpeakerPlace`). */
export function useEarlierPages(shown: readonly ConversationItem[]): number {
  const [known, setKnown] = useState<EarlierPages>(() => ({
    first: shown[0]?.itemId,
    landed: 0,
  }));
  const pages = earlierPages(known, shown);
  if (pages !== known) setKnown(pages);
  return pages.landed;
}
