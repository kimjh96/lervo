import type { ImageMark } from "@lervo/session-host-contract";

/** A workspace's session, whose conversation the controller shows. */
export interface SessionTarget {
  readonly workspaceId: string;
  readonly sessionId: string;
  /** The instruction that started the work, shown until the session's own copy arrives. */
  readonly firstMessage?: string;
  /** The images pasted with that instruction, shown with it. */
  readonly firstImages?: readonly ImageMark[];
  /** Whether the session last ran in another mode, so it opens in the native conversation first. */
  readonly reopenNatively?: boolean;
  /**
   * False when the session host reported no running session as the view opened. Such a session
   * opens first rather than attach and be refused, which saves a round trip; opening finds a
   * session that runs after all, so a stale report costs nothing more.
   */
  readonly running?: boolean;
  /** Whether the session host reached now can name a page's sequence; without it, none is asked. */
  readonly pagesNameSequence: () => boolean;
  /** Whether it can hold back a page its index was never synced for; without it, any page shows. */
  readonly holdsUnsynced?: () => boolean;
}
