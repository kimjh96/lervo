import { useCallback } from "react";

import { rowOf, type WindowItem } from "../../model/row-names";

/** The key of the conversation's first row. */
const FIRST_ROW = "first-row";

/**
 * The key each row of the list keeps. The conversation's first item keeps one key, so the session's
 * copy of the first message replaces the stand-in of work just sent in place instead of mounting
 * its row again. The copy of a reply sent from the card takes that reply's row (`sentRows`) the same
 * way.
 */
export function useRowKeys(
  shown: readonly WindowItem[],
  startsConversation: boolean,
  sentRows: ReadonlyMap<string, string>,
): (index: number) => string | number {
  return useCallback(
    (index: number) => {
      if (index === 0 && startsConversation) return FIRST_ROW;
      const item = shown[index];
      return item === undefined ? index : (sentRows.get(item.itemId) ?? rowOf(item));
    },
    [shown, startsConversation, sentRows],
  );
}
