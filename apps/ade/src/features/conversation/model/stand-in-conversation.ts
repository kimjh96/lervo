import { IMAGE_NOT_FOUND, type ImageMark } from "@lervo/session-host-contract";

import { RequestFailure } from "../../../ports";
import type { ConversationSource } from "./source";
import { standInWindow } from "./stand-in";
import { type ConversationStoreHold, holdConversationStore } from "./store";

/**
 * The conversation of work just sent, while the core creates its workspace: the instruction as
 * the first message, and nothing to load or send yet. The session's conversation continues it
 * with the same stand-in, so the view does not change when the workspace exists.
 */
export class StandInConversation implements ConversationSource {
  /** The store while the stand-in shows, so a conversation closed before it writes nothing. */
  private hold: ConversationStoreHold | null = null;

  constructor(
    private readonly firstMessage: string,
    private readonly now: () => number = Date.now,
    private readonly firstImages: readonly ImageMark[] = [],
  ) {}

  async open(): Promise<void> {
    this.hold = holdConversationStore();
    this.hold.set({
      sessionId: null,
      window: standInWindow(this.firstMessage, this.now(), this.firstImages),
      loadingEarlier: false,
      earlierFailure: null,
      loadingLater: false,
      latestFailure: null,
      arrived: new Set(),
      paged: new Set(),
      error: null,
    });
  }

  close(): void {
    this.hold?.release();
  }

  send(): Promise<void> {
    return Promise.reject(new RequestFailure("session_not_started"));
  }

  interrupt(): Promise<void> {
    return Promise.reject(new RequestFailure("session_not_started"));
  }

  /** The work's own images are in the cache already; the session host keeps none yet. */
  readImage(): Promise<string> {
    return Promise.reject(new RequestFailure(IMAGE_NOT_FOUND));
  }

  async checkMessage(): Promise<"absent"> {
    return "absent";
  }

  readMessage(): Promise<string> {
    return Promise.reject(new RequestFailure("session_not_started"));
  }

  async loadEarlier(): Promise<void> {}

  async retryEarlier(): Promise<void> {}

  async loadLater(): Promise<void> {}

  /** The stand-in window holds the whole conversation, so it keeps every item wherever they stand. */
  readerAtLiveEnd(): void {}

  /** The stand-in window holds the whole conversation, which ends at the live end. */
  async showLatest(): Promise<boolean> {
    return true;
  }
}
