import { useCallback } from "react";

/** The key of the conversation's first row. */
const FIRST_ROW = "first-row";

/**
 * The key each row of the list keeps. The conversation's first item keeps one key, so the session's
 * copy of the first message replaces the stand-in of work just sent in place instead of mounting
 * its row again. The copy of a reply sent from the card takes that reply's row (`sentRows`) the same
 * way.
 */
export function useRowKeys(
  shown: readonly { readonly itemId: string }[],
  startsConversation: boolean,
  sentRows: ReadonlyMap<string, string>,
): (index: number) => string | number {
  return useCallback(
    (index: number) => {
      if (index === 0 && startsConversation) return FIRST_ROW;
      const itemId = shown[index]?.itemId;
      return itemId === undefined ? index : (sentRows.get(itemId) ?? itemId);
    },
    [shown, startsConversation, sentRows],
  );
}
