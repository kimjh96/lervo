import type { ConversationItem } from "@lervo/session-host-contract";
import { createContext, useContext, useState } from "react";

import { type HeldWord, type HeldWords, heldWords, shownPlain } from "../model/held-words";

const HeldContext = createContext<HeldWord | undefined>(undefined);

/** Gives a row's message the line it folds behind, if any. */
export const HeldWordProvider = HeldContext.Provider;

/** The line the row's message folds behind; undefined when it shows. */
export const useHeldWord = (): HeldWord | undefined => useContext(HeldContext);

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
