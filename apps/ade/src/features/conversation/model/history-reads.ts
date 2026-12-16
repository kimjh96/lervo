// Reads the conversation's history into the window a page at a time: the page before its first
// item, the page after its last, and the newest page a jump asks for. Each read keeps its own
// failure in the store with the item it started from, so the view can show it where it failed.
import type { ConversationPageMessage } from "@lervo/session-host-contract";

import { failureCode } from "../../../ports";
import { earlierRetryable, shownEarlierFailure } from "./earlier-failure";
import { useConversationStore } from "./store";
import { applyPage, emptyWindow } from "./window";

/** Reads one page of the session shown: the newest, or the one before or after an item. */
export type ReadPage = (
  side: "latest" | "before" | "after",
  anchor?: string,
) => Promise<ConversationPageMessage>;

/**
 * Loads the page before the window's first item. A read that failed is not sent again by
 * scrolling, only by `readEarlierAgain`, so a session host that does not answer is not asked again
 * at every scroll; the failure keeps its code until then.
 */
export async function readEarlier(read: ReadPage): Promise<void> {
  const state = useConversationStore.getState();
  const first = state.window.items[0];
  if (!state.window.hasEarlier || state.loadingEarlier || first === undefined) return;
  if (shownEarlierFailure(state.earlierFailure, state.window) !== null) return;
  useConversationStore.setState({ loadingEarlier: true, earlierFailure: null });
  try {
    const page = await read("before", first.itemId);
    useConversationStore.setState({
      window: applyPage(useConversationStore.getState().window, page, "before", first.itemId),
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
export async function readEarlierAgain(read: ReadPage): Promise<void> {
  const failure = useConversationStore.getState().earlierFailure;
  if (failure === null || !earlierRetryable(failure.code)) return;
  useConversationStore.setState({ earlierFailure: null });
  await readEarlier(read);
}

/** Loads the page after the window's last item, when the window does not reach the live end. */
export async function readLater(read: ReadPage): Promise<void> {
  const state = useConversationStore.getState();
  const last = state.window.items.at(-1);
  if (!state.window.hasLater || state.loadingLater || last === undefined) return;
  useConversationStore.setState({ loadingLater: true });
  try {
    const page = await read("after", last.itemId);
    useConversationStore.setState({
      window: applyPage(useConversationStore.getState().window, page, "after", last.itemId),
    });
  } finally {
    useConversationStore.setState({ loadingLater: false });
  }
}

/**
 * Replaces the window with the newest page, for "Jump to latest" after reading history. Resolves
 * whether the window reaches the live end; a page it could not read keeps its code with the item
 * the window ended at as `latestFailure`, which the jump shows, until the next jump.
 */
export async function readLatest(read: ReadPage): Promise<boolean> {
  const { window } = useConversationStore.getState();
  const last = window.items.at(-1);
  if (!window.hasLater || last === undefined) return true;
  useConversationStore.setState({ latestFailure: null });
  try {
    const page = await read("latest");
    useConversationStore.setState({ window: applyPage(emptyWindow, page, "latest") });
    return true;
  } catch (failure) {
    useConversationStore.setState({
      latestFailure: { after: last.itemId, code: failureCode(failure) },
    });
    return false;
  }
}
