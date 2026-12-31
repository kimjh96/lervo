import { create } from "zustand";

import { forgetArrivals, withoutArrivals } from "../../workspaces/model";
import type { EarlierFailure } from "./earlier-failure";
import type { LatestFailure } from "./latest-failure";
import type { OpenFailed } from "./open-failure";
import { type ConversationWindow, emptyWindow } from "./window";

interface ConversationStore {
  /**
   * The session whose items the window holds, or null while it holds none of a session's, as the
   * stand-in of work just sent or a conversation still opening. Item ids are positions in a
   * session, so the view keys what it keeps by item on this too (`shownSession`).
   */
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
  /** Those of them the last live page brought: history the saved rows lacked, not new lines. */
  readonly paged: ReadonlySet<string>;
  /**
   * When the text the last frame added to each streaming item reached the page, by item. The
   * pacer counts its time from then rather than from the frame that rendered it.
   */
  readonly grownAt: Readonly<Record<string, number>>;
  /** The last open that failed, until an open succeeds. */
  readonly error: OpenFailed | null;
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
  paged: new Set(),
  grownAt: {},
  error: null,
  holder: null,
}));

type Write =
  Partial<ConversationStore> | ((state: ConversationStore) => Partial<ConversationStore>);

/** One open conversation's hold of the store: its writes land only while no other took it. */
export interface ConversationStoreHold {
  holds(): boolean;
  set(write: Write): void;
  /** Counts `itemIds` as arriving only until their rows have entered. */
  forget(itemIds: readonly string[]): void;
  /** Lets go of the store, when no other conversation took it since. */
  release(): void;
}

/** The hold of a conversation that has not opened, whose writes land nowhere. */
export const NOT_HELD: ConversationStoreHold = {
  holds: () => false,
  set: () => undefined,
  forget: () => undefined,
  release: () => undefined,
};

/** Takes the store for the conversation that opens; the one that held it writes nothing more. */
export function holdConversationStore(): ConversationStoreHold {
  const token = {};
  useConversationStore.setState({ holder: token });
  const holds = () => useConversationStore.getState().holder === token;
  const set = (write: Write) => {
    if (holds()) useConversationStore.setState(write);
  };
  return {
    holds,
    set,
    forget(itemIds) {
      forgetArrivals(itemIds, (done) =>
        set(({ arrived }) => ({ arrived: withoutArrivals(arrived, done) })),
      );
    },
    release() {
      if (holds()) useConversationStore.setState({ holder: null });
    },
  };
}
