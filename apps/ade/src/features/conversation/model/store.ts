import type { ConversationItem } from "@lervo/session-host-contract";
import { create } from "zustand";

import { type ConversationWindow, emptyWindow } from "./window";

interface ConversationStore {
  /** The session the open conversation shows, or null before it opens. */
  readonly sessionId: string | null;
  readonly window: ConversationWindow;
  /** What the owner wrote while the agent was being stopped, until the session shows it. */
  readonly sending: readonly ConversationItem[];
  readonly loadingEarlier: boolean;
  readonly loadingLater: boolean;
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
  sending: [],
  loadingEarlier: false,
  loadingLater: false,
  arrived: new Set(),
  grownAt: {},
  error: null,
  errorProcess: null,
}));
