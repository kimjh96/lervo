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
}));
