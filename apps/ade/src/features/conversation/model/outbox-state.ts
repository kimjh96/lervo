// What a conversation's outbox shows: its replies on their way, those that came back, and what the
// card is to give up.
import { createStore } from "zustand/vanilla";

import type { Recall } from "./card-recall";
import type { OutgoingReply, ReturnedReplies } from "./outgoing-reply";

export interface OutboxState {
  readonly replies: readonly OutgoingReply[];
  /** The session's copies that stand in a sent reply's row, by the row's name, to that row's key. */
  readonly rows: ReadonlyMap<string, string>;
  readonly returned: ReturnedReplies | null;
  /** Why the card gives up what the app before this one left in it. */
  readonly recall: Recall | null;
}

/** Nothing on its way, as a conversation without a reply card shows. */
export const NOTHING_SENT = createStore<OutboxState>(() => ({
  replies: [],
  rows: new Map(),
  returned: null,
  recall: null,
}));
