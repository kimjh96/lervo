import { gotNoAnswer } from "../../../ports";
import type { ConversationWindow } from "./window";

/**
 * An earlier page that could not be read: the item it would have come before, and the session
 * host's code. It belongs to that read, so it shows only while the window still starts there.
 */
export interface EarlierFailure {
  readonly before: string;
  readonly code: string;
}

/** Whether reading the same earlier page again can succeed after it failed with `code`. */
export function earlierRetryable(code: string): boolean {
  return gotNoAnswer(code);
}

/** The failure the window shows: none once the window starts at another item. */
export function shownEarlierFailure(
  failure: EarlierFailure | null,
  window: ConversationWindow | undefined,
): EarlierFailure | null {
  return failure !== null && window?.items[0]?.itemId === failure.before ? failure : null;
}
