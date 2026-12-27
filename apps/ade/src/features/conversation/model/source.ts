import type { SentImage } from "@lervo/session-host-contract";

import type { MessageNumbering } from "./reply-sending";

/**
 * What the conversation view drives: a live session, or the work being started before its
 * session exists. Each kind is one strategy, so the view never branches on it.
 */
export interface ConversationSource {
  /** Shows the conversation's window and starts following it. */
  open(): Promise<void>;
  close(): void;
  /**
   * Sends a reply, with the images it carries; it resolves once the provider received it and
   * rejects with the failure.
   */
  send(text: string, images?: readonly SentImage[], numbering?: MessageNumbering): Promise<void>;
  /** What became of the message `messageId` numbers, as after a restart. */
  checkMessage(messageId: string): Promise<"written" | "returned" | "unknown" | "absent">;
  /**
   * Stops the running turn and keeps the session; it resolves once the provider received the
   * request, and the turn's end follows as status.
   */
  interrupt(): Promise<void>;
  /**
   * The bytes of an image a message of `lane` carried (`laneOf`), as a data URL: each session keeps
   * its own. It rejects with `image_not_found`, whose `reason` is there only when the session host
   * was given the image and could not save it.
   */
  readImage(imageId: string, lane: string): Promise<string>;
  /** The whole of a message of the owner's that Lervo keeps, by its number; rejects without it. */
  readMessage(messageId: string): Promise<string>;
  loadEarlier(): Promise<void>;
  /** Reads the earlier page that failed again, when its failure says it can succeed. */
  retryEarlier(): Promise<void>;
  loadLater(): Promise<void>;
  /**
   * Whether the reader stands at the live end: away from it, the window drops none of its items
   * until they stand there again, and what arrives stops at its bound.
   */
  readerAtLiveEnd(live: boolean): void;
  /**
   * Shows the newest page for a jump to the latest. Resolves whether the window reaches the live
   * end; one that could not read it keeps the failure in the store as `latestFailure`.
   */
  showLatest(): Promise<boolean>;
}
