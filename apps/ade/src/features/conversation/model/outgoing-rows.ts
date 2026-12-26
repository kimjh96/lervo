// The replies on their way as rows of the conversation (ADE design patterns, "Sending").
import type { ConversationItem } from "@lervo/session-host-contract";

import type { OutgoingReply } from "./reply-outbox";
import type { RoomView } from "./room";

/** How far before the press a reply's copy may be stamped, by the core's clock. */
const SKEW_MS = 1_000;

type UserMessage = Extract<ConversationItem, { kind: "user_message" }>;

/**
 * The session's copy of each reply that has one among `items`, by item ID, to the reply's key. The
 * session names no copy's reply, so a copy is the first message with the same words and as many
 * images, stamped no earlier than the press, that no other reply's row holds (`rows`, as
 * `standingRows` answers them).
 */
export function arrivedCopies(
  items: readonly ConversationItem[],
  replies: readonly OutgoingReply[],
  rows: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const reply of replies) {
    if (reply.landed || reply.stage === "waiting") continue;
    const copy = items.find(
      (item) =>
        item.kind === "user_message" &&
        item.createdAtMs >= reply.sentAtMs - SKEW_MS &&
        item.text === reply.text &&
        // What the app held when it ended knows its words alone, and an agent it was routed to has
        // a copy without its images.
        (reply.held || (item.images?.length ?? 0) === reply.marks.length) &&
        !rows.has(item.itemId) &&
        !found.has(item.itemId),
    );
    if (copy !== undefined) found.set(copy.itemId, reply.key);
  }
  return found;
}

/**
 * The rows sent replies stand in, by the item each shows now. A turn several agents have shows its
 * earliest copy, so one that arrives later but is stamped earlier takes the row over (`copies`).
 */
export function standingRows(
  rows: ReadonlyMap<string, string>,
  copies: RoomView["copies"],
): ReadonlyMap<string, string> {
  if (![...rows.keys()].some((itemId) => copies.has(itemId))) return rows;
  return new Map([...rows].map(([itemId, key]) => [copies.get(itemId) ?? itemId, key]));
}

/** The replies whose copy has not arrived, as the messages the conversation ends with. */
export function outgoingRows(
  replies: readonly OutgoingReply[],
  copies: ReadonlyMap<string, string>,
): UserMessage[] {
  const arrived = new Set(copies.values());
  return replies
    .filter((reply) => !reply.landed && !arrived.has(reply.key))
    .map((reply) => ({
      kind: "user_message",
      itemId: reply.key,
      createdAtMs: reply.sentAtMs,
      state: "complete",
      text: reply.text,
      ...(reply.marks.length === 0 ? {} : { images: [...reply.marks] }),
    }));
}
