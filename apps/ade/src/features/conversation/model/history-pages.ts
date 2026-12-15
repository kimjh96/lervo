import type { ConversationPageMessage } from "@lervo/session-host-contract";

import { failureCode } from "../../../ports";
import { earlierRetryable, shownEarlierFailure } from "./earlier-failure";
import { useConversationStore } from "./store";
import { applyPage, emptyWindow } from "./window";

/** Where a page reads from: the newest page, or the page before or after an item. */
export type PageSide = "latest" | "before" | "after";

/** Reads one page of the session's conversation. */
export type ReadPage = (side: PageSide, anchor?: string) => Promise<ConversationPageMessage>;

/**
 * Reads the pages around the window a conversation shows: earlier pages as the reader scrolls up,
 * later pages when the window does not reach the live end, and the newest page on "Jump to latest".
 */
export class HistoryPages {
  constructor(private readonly read: ReadPage) {}

  /**
   * Loads the page before the window's first item. A read that failed is not sent again by
   * scrolling, only by `retryEarlier`, so a session host that does not answer is not asked again
   * at every scroll; the failure keeps its code until then.
   */
  async loadEarlier(): Promise<void> {
    const state = useConversationStore.getState();
    const first = state.window.items[0];
    if (!state.window.hasEarlier || state.loadingEarlier || first === undefined) return;
    if (shownEarlierFailure(state.earlierFailure, state.window) !== null) return;
    useConversationStore.setState({ loadingEarlier: true, earlierFailure: null });
    try {
      const page = await this.read("before", first.itemId);
      useConversationStore.setState({
        window: applyPage(useConversationStore.getState().window, page, "before"),
      });
    } catch (failure) {
      useConversationStore.setState({
        earlierFailure: { before: first.itemId, code: failureCode(failure) },
      });
    } finally {
      useConversationStore.setState({ loadingEarlier: false });
    }
  }

  /** Reads the earlier page that failed again, when its failure says it can succeed. */
  async retryEarlier(): Promise<void> {
    const failure = useConversationStore.getState().earlierFailure;
    if (failure === null || !earlierRetryable(failure.code)) return;
    useConversationStore.setState({ earlierFailure: null });
    await this.loadEarlier();
  }

  /** Loads the page after the window's last item, when the window does not reach the live end. */
  async loadLater(): Promise<void> {
    const state = useConversationStore.getState();
    const last = state.window.items.at(-1);
    if (!state.window.hasLater || state.loadingLater || last === undefined) return;
    useConversationStore.setState({ loadingLater: true });
    try {
      const page = await this.read("after", last.itemId);
      useConversationStore.setState({
        window: applyPage(useConversationStore.getState().window, page, "after"),
      });
    } finally {
      useConversationStore.setState({ loadingLater: false });
    }
  }

  /** Replaces the window with the newest page, for "Jump to latest" after reading history. */
  async showLatest(): Promise<void> {
    if (!useConversationStore.getState().window.hasLater) return;
    const page = await this.read("latest");
    useConversationStore.setState({ window: applyPage(emptyWindow, page, "latest") });
  }
}
