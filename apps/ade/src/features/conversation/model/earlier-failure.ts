import type { ConversationWindow } from "./window";

/**
 * An earlier page that could not be read: the item it would have come before, and the session
 * host's code. It belongs to that read, so it shows only while the window still starts there.
 */
export interface EarlierFailure {
  readonly before: string;
  readonly code: string;
}

/**
 * The codes of a read that got no answer: it timed out, or the session host could not be reached.
 * Only such a read can succeed when sent again unchanged; a refusal, such as `range_invalid` for
 * an item the session no longer holds or `conversation_index_corrupt`, answers the same again.
 */
const UNANSWERED: ReadonlySet<string> = new Set(["request_timeout", "session_host_unavailable"]);

/** Whether reading the same earlier page again can succeed after it failed with `code`. */
export function earlierRetryable(code: string): boolean {
  return UNANSWERED.has(code);
}

/** The failure the window shows: none once the window starts at another item. */
export function shownEarlierFailure(
  failure: EarlierFailure | null,
  window: ConversationWindow,
): EarlierFailure | null {
  return failure !== null && window.items[0]?.itemId === failure.before ? failure : null;
}
