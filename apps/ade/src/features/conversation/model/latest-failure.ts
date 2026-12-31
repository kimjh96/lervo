import type { ConversationWindow } from "./window";

/**
 * A newest page a jump to the latest could not read: the item the window ended at when the jump
 * asked, and the session host's code. It belongs to that window, so it shows only while the window
 * still ends there before the live end.
 */
export interface LatestFailure {
  readonly after: string;
  readonly code: string;
}

/** The failure the jump shows: none once the window ends at another item or at the live end. */
export function shownLatestFailure(
  failure: LatestFailure | null,
  window: ConversationWindow | undefined,
): LatestFailure | null {
  return failure !== null &&
    window?.hasLater === true &&
    window.items.at(-1)?.itemId === failure.after
    ? failure
    : null;
}
