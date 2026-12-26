// Which rows of the conversation draw, for `scripts/drawn-rows-checks.mjs`. A row reads the text its
// item has grown to each time it draws, so the page counts those reads and the app keeps no counter.
import { useConversationStore } from "../../src/features/conversation/model/store";

const drawn = new Set<string>();

/** Counts the rows that draw from now on. */
export function countDrawn(): void {
  const grown = new Proxy<Record<string, string>>(
    {},
    {
      get: (_none, itemId) => {
        if (typeof itemId === "string") drawn.add(itemId);
        return undefined;
      },
    },
  );
  useConversationStore.setState(({ window }) => ({ window: { ...window, grown } }));
}

/** How many rows drew since the last call. */
export function takeDrawn(): number {
  const rows = drawn.size;
  drawn.clear();
  return rows;
}
