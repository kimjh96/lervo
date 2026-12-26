import type { ConversationItem } from "@lervo/session-host-contract";
import { createContext, useContext, useState } from "react";

import { type HeldWords, heldWords, NONE_HELD, shownPlain } from "../model/held-words";

const HeldContext = createContext<HeldWords>(NONE_HELD);

/** Gives the rows the words that fold under a held answer. */
export const HeldWordsProvider = HeldContext.Provider;

/** The line `itemId` folds behind, and how many messages that line holds; undefined when it shows. */
export function useHeldWord(
  itemId: string,
): { readonly line: string; readonly count: number } | undefined {
  const held = useContext(HeldContext);
  const line = held.lineOf.get(itemId);
  return line === undefined ? undefined : { line, count: held.lines.get(line) ?? 1 };
}

/** No message was shown yet. */
const NONE_PLAIN: ReadonlySet<string> = new Set();

/**
 * The words that fold in a window (`heldWords`), found again as it changes. A message the window
 * showed unfolded, as one whose mark lies on an earlier page, stays so: folding it when that page
 * lands would take it from under the reader.
 */
export function useHeldWords(items: readonly ConversationItem[]): HeldWords {
  const [found, setFound] = useState({ items, held: heldWords(items, NONE_PLAIN) });
  if (found.items === items) return found.held;
  const held = heldWords(items, shownPlain(found.items, found.held));
  setFound({ items, held });
  return held;
}
