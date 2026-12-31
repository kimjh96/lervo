// The replies on their way as rows of the conversation (ADE design patterns, "Sending").
import type { ConversationItem } from "@lervo/session-host-contract";

import type { OutgoingReply } from "./outgoing-reply";
import type { MemberRows, RoomView } from "./room";
import { rowOf } from "./row-names";

/** How far before the press a reply's copy may be stamped, by the core's clock. */
const SKEW_MS = 1_000;

type UserMessage = Extract<ConversationItem, { kind: "user_message" }>;

/** What is read of an agent's session. */
type ReadLane = Pick<MemberRows, "agentId" | "window">;

/**
 * The replies that are history before their copy was seen, as when the person left the conversation
 * as they sent one and came back much later. An agent that has a reply holds its copy, so where its
 * session, or the lead's, which the timeline starts with, is read only from after it had the reply,
 * the copy stands above what is read. The press says less: a reply can reach its agent long after. No row at the end stands for such a reply, and its copy keeps the
 * place of its time when a page brings it.
 */
export function passedReplies(
  replies: readonly OutgoingReply[],
  leadAgentId: string | null,
  lead: ReadLane["window"],
  members: readonly ReadLane[],
): readonly OutgoingReply[] {
  const startsAfter = ({ items, hasEarlier }: ReadLane["window"], reachedAtMs: number) =>
    hasEarlier && items[0] !== undefined && items[0].createdAtMs > reachedAtMs;
  const liesAbove = ({ landed, stage, reachedAtMs, to }: OutgoingReply) =>
    !landed &&
    reachedAtMs !== null &&
    (stage === "sent" || stage === "partly") &&
    (startsAfter(lead, reachedAtMs) ||
      members.some(
        ({ agentId, window }) =>
          (to.length === 0 ? agentId === leadAgentId : to.includes(agentId)) &&
          startsAfter(window, reachedAtMs),
      ));
  return replies.filter(liesAbove);
}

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
        // What the app held when it ended knows its words alone.
        (reply.held || (item.images?.length ?? 0) === reply.marks.length) &&
        !rows.has(item.itemId) &&
        !found.has(item.itemId),
    );
    if (copy !== undefined) found.set(copy.itemId, reply.key);
  }
  return found;
}

/**
 * The rows sent replies stand in (`rows`, by row name), by the item each shows now. An index that
 * moved gives a copy's item ID to another message, while its row keeps its name. A turn several
 * agents have shows its earliest copy, so one that arrives later but is stamped earlier takes the
 * row over (`copies`).
 */
export function standingRows(
  items: readonly ConversationItem[],
  rows: ReadonlyMap<string, string>,
  copies: RoomView["copies"],
): ReadonlyMap<string, string> {
  if (rows.size === 0) return NO_ROWS;
  const shown = new Map(
    items.flatMap((item) => (rows.has(rowOf(item)) ? [[rowOf(item), item.itemId] as const] : [])),
  );
  return new Map(
    [...rows].flatMap(([row, key]) => {
      const itemId = shown.get(row);
      return itemId === undefined ? [] : [[copies.get(itemId) ?? itemId, key] as const];
    }),
  );
}

const NO_ROWS: ReadonlyMap<string, string> = new Map();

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
