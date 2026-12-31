// Reads the conversation's history into the window a page at a time: the page before its first
// item, the page after its last, and the newest page a jump asks for. Each read keeps its own
// failure in the store with the item it started from, so the view can show it where it failed.
// Every write goes through the reading conversation's hold, so a read that answers after its
// conversation closed changes nothing of the one open now.
import type { ConversationPageMessage } from "@lervo/session-host-contract";

import { failureCode } from "../../../ports";
import { earlierRetryable, shownEarlierFailure } from "./earlier-failure";
import type { PageSide } from "./page-reader";
import { type ConversationStoreHold, useConversationStore } from "./store";
import { applyPage, emptyWindow } from "./window";

/** Reads one page of the session shown: the newest, or the one before or after an item. */
export type ReadPage = (side: PageSide, anchor?: string) => Promise<ConversationPageMessage>;

/**
 * Loads the page before the window's first item. A read that failed is not sent again by
 * scrolling, only by `readEarlierAgain`, so a session host that does not answer is not asked again
 * at every scroll; the failure keeps its code until then.
 */
export async function readEarlier(read: ReadPage, hold: ConversationStoreHold): Promise<void> {
  if (!hold.holds()) return;
  const state = useConversationStore.getState();
  const first = state.window.items[0];
  if (!state.window.hasEarlier || state.loadingEarlier || first === undefined) return;
  if (shownEarlierFailure(state.earlierFailure, state.window) !== null) return;
  hold.set({ loadingEarlier: true, earlierFailure: null });
  try {
    const page = await read("before", first.itemId);
    hold.set((current) => ({
      window: applyPage(current.window, page, "before", first.itemId),
    }));
  } catch (failure) {
    hold.set({
      earlierFailure: { before: first.itemId, code: failureCode(failure) },
    });
  } finally {
    hold.set({ loadingEarlier: false });
  }
}

/** Reads the earlier page that failed again, when its failure says it can succeed. */
export async function readEarlierAgain(read: ReadPage, hold: ConversationStoreHold): Promise<void> {
  const failure = useConversationStore.getState().earlierFailure;
  if (!hold.holds() || failure === null || !earlierRetryable(failure.code)) return;
  hold.set({ earlierFailure: null });
  await readEarlier(read, hold);
}

/** Loads the page after the window's last item, when the window does not reach the live end. */
export async function readLater(read: ReadPage, hold: ConversationStoreHold): Promise<void> {
  if (!hold.holds()) return;
  const state = useConversationStore.getState();
  const last = state.window.items.at(-1);
  if (!state.window.hasLater || state.loadingLater || last === undefined) return;
  hold.set({ loadingLater: true });
  try {
    const page = await read("after", last.itemId);
    hold.set((current) => ({
      window: applyPage(current.window, page, "after", last.itemId),
    }));
  } finally {
    hold.set({ loadingLater: false });
  }
}

/**
 * Replaces the window with the newest page, for "Jump to latest" after reading history. Resolves
 * whether the window reaches the live end; a page it could not read keeps its code with the item
 * the window ended at as `latestFailure`, which the jump shows, until the next jump. A
 * conversation that no longer holds the store shows no page, so its jump resolves false.
 */
export async function readLatest(read: ReadPage, hold: ConversationStoreHold): Promise<boolean> {
  if (!hold.holds()) return false;
  const { window } = useConversationStore.getState();
  const last = window.items.at(-1);
  if (!window.hasLater || last === undefined) return true;
  hold.set({ latestFailure: null });
  try {
    const page = await read("latest");
    hold.set(({ window: { moves } }) => ({
      window: applyPage(
        moves === undefined ? emptyWindow : { ...emptyWindow, moves },
        page,
        "latest",
      ),
    }));
    return hold.holds();
  } catch (failure) {
    hold.set({
      latestFailure: { after: last.itemId, code: failureCode(failure) },
    });
    return false;
  }
}
