import { useMemo } from "react";

import type { ConversationItem } from "@lervo/session-host-contract";
import { withFolded } from "../../model/held-words";
import { useOver } from "../conversation-list";
import { useHeldWords } from "../held-words-context";

/**
 * What the lines above fold away: the rows `over` them, the words they hold (`held`), and `silent`,
 * the rows of either kind that show nothing while the lines are closed.
 */
export function useFoldedRows(items: readonly ConversationItem[]) {
  const over = useOver(items);
  const held = useHeldWords(items);
  const silent = useMemo(() => withFolded(over, held), [over, held]);
  return { over, held, silent };
}
