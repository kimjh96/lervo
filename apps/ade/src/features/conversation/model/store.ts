import { create } from "zustand";

import type { EarlierFailure } from "./earlier-failure";
import type { LatestFailure } from "./latest-failure";
import { type ConversationWindow, emptyWindow } from "./window";

interface ConversationStore {
  /** The session the open conversation shows, or null before it opens. */
  readonly sessionId: string | null;
  readonly window: ConversationWindow;
  readonly loadingEarlier: boolean;
  /** The last earlier page that could not be read, until a read of it succeeds or is sent again. */
  readonly earlierFailure: EarlierFailure | null;
  readonly loadingLater: boolean;
  /** The newest page a jump to the latest could not read, until the next jump. */
  readonly latestFailure: LatestFailure | null;
  /** Items that arrived while the user watched; only these animate (ADE motion). */
  readonly arrived: ReadonlySet<string>;
  /**
   * When the text the last frame added to each streaming item reached the page, by item. The
   * pacer counts its time from then rather than from the frame that rendered it.
   */
  readonly grownAt: Readonly<Record<string, number>>;
  readonly error: string | null;
  /** The process that holds the session, when `error` is `session_held_elsewhere` and one was found. */
  readonly errorProcess: string | null;
  /**
   * The open conversation's hold, whose writes alone land. Every conversation shares this store,
   * and a read a closed one started can answer after another opened; item ids are positions in a
   * session, so they cannot tell the two apart.
   */
  readonly holder: object | null;
}

export const useConversationStore = create<ConversationStore>(() => ({
  sessionId: null,
  window: emptyWindow,
  loadingEarlier: false,
  earlierFailure: null,
  loadingLater: false,
  latestFailure: null,
  arrived: new Set(),
  grownAt: {},
  error: null,
  errorProcess: null,
  holder: null,
}));

type Write =
  Partial<ConversationStore> | ((state: ConversationStore) => Partial<ConversationStore>);

/** One open conversation's hold of the store: its writes land only while no other took it. */
export interface ConversationStoreHold {
  holds(): boolean;
  set(write: Write): void;
  /** Lets go of the store, when no other conversation took it since. */
  release(): void;
}

/** Takes the store for the conversation that opens; the one that held it writes nothing more. */
export function holdConversationStore(): ConversationStoreHold {
  const token = {};
  useConversationStore.setState({ holder: token });
  const holds = () => useConversationStore.getState().holder === token;
  return {
    holds,
    set(write) {
      if (holds()) useConversationStore.setState(write);
    },
    release() {
      if (holds()) useConversationStore.setState({ holder: null });
    },
  };
}
