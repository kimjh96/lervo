// Reads pages of a session's conversation while the session goes on. The session host reads a page
// at one sequence and sends it later, so a change can reach the interface before the page yet be
// missing from it. The page names its sequence (`throughSequence`), which tells those changes from
// the ones it already holds.
import {
  type ConversationAppendedMessage,
  type ConversationDeltaMessage,
  type ConversationItem,
  type ConversationPageMessage,
  RANGE_INVALID,
} from "@lervo/session-host-contract";

import { RequestFailure, type SessionHost } from "../../../ports";
import { PAGE_ITEMS } from "./window";

type LiveMessage = ConversationAppendedMessage | ConversationDeltaMessage;

/** The page to read: the newest, or the one before or after an item. */
export type PageSide = "latest" | "before" | "after";

/** Reads pages, each with what its session said while it was read. */
export class PageReader {
  /** What was heard during each read under way, so nothing is kept at rest. */
  private readonly reads = new Set<LiveMessage[]>();

  constructor(
    private readonly client: SessionHost,
    /**
     * Whether the session host reached now knows `withSequence`. An older one ends the connection
     * on a request with a field it does not know.
     */
    private readonly namesSequence: () => boolean,
    /**
     * Runs as a page arrives, before the reader's owner applies it. An owner that holds streamed
     * text back for a frame lets it go here: the page holds that text too.
     */
    private readonly arriving: () => void = () => undefined,
  ) {}

  /** Tells the reader what a session said live. */
  hear(message: LiveMessage): void {
    for (const heard of this.reads) heard.push(message);
  }

  /** With `synced`, an index not brought to its transcript answers no page (`session_not_found`). */
  async read(
    sessionId: string,
    side: PageSide,
    anchor?: string,
    synced = false,
  ): Promise<ConversationPageMessage> {
    const heard: LiveMessage[] = [];
    this.reads.add(heard);
    try {
      const answer = await this.client.request(() => ({
        kind: "conversation.range",
        sessionId,
        // The newest page and each earlier page both read toward the start.
        direction: side === "after" ? "after" : "before",
        limit: PAGE_ITEMS,
        ...(anchor === undefined ? {} : { anchorItemId: anchor }),
        ...(this.namesSequence() ? { withSequence: true } : {}),
        ...(synced ? { synced } : {}),
      }));
      if (answer.kind !== "conversation.page") throw new RequestFailure(RANGE_INVALID);
      this.arriving();
      return caughtUp(answer, heard);
    } finally {
      this.reads.delete(heard);
    }
  }
}

/**
 * Applies to `page` the changes after its sequence, in order. Changes up to it are in the page
 * already. A page that names no sequence is taken to hold everything heard: it is a stored page,
 * whose session changes nothing, or comes from an older session host, which had sent nearly all of
 * it before it read the page.
 */
function caughtUp(
  page: ConversationPageMessage,
  heard: readonly LiveMessage[],
): ConversationPageMessage {
  const through = page.throughSequence;
  if (through === undefined) return page;
  const later = heard.filter(
    (message) => message.sessionId === page.sessionId && message.sequence > through,
  );
  if (later.length === 0) return page;
  const items = new Map(page.items.map((item) => [item.itemId, item]));
  for (const message of later) {
    if (message.kind === "conversation.appended") {
      for (const item of message.items)
        // A new item follows the page only when the page reaches the live end.
        if (items.has(item.itemId) || !page.hasLater) items.set(item.itemId, item);
      continue;
    }
    const item = items.get(message.itemId);
    if (item !== undefined) items.set(item.itemId, grown(item, message.append));
  }
  return { ...page, items: [...items.values()] };
}

/** The item with streamed text added, when it is one that carries text. */
function grown(item: ConversationItem, append: string): ConversationItem {
  return "text" in item ? { ...item, text: item.text + append } : item;
}
