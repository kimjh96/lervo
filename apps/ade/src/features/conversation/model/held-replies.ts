// The replies on their way as the app stores them, so one that ends at once still has their words.
import type { Drafts } from "../../../ports";

/** A stored reply: its number, when it left the card, and its message. */
export interface HeldReply {
  readonly messageId: string | undefined;
  readonly sentAtMs: number;
  readonly text: string;
}

/** A stored reply's first line: its number, or `-` without one, and when it left the card. */
const FIRST_LINE = /^(msg_[0-9a-f]{24}|-) (\d+)\n/u;

/**
 * Where a conversation's `index`th reply is stored. Each has a place of its own, so a message too
 * long to store whole keeps its first part, as a draft does, and never costs another its words.
 */
const placeOf = (draftKey: string, index: number) =>
  `${draftKey}\u0000sending${index === 0 ? "" : `\u0000${index}`}`;

/** The stored replies, in the order they were sent. */
export function readHeld(drafts: Drafts, draftKey: string): HeldReply[] {
  const held: HeldReply[] = [];
  for (let index = 0; ; index += 1) {
    const stored = drafts.read(placeOf(draftKey, index));
    const [line, messageId, sentAt] = FIRST_LINE.exec(stored) ?? [];
    if (line === undefined) return held;
    held.push({
      messageId: messageId === "-" ? undefined : messageId,
      sentAtMs: Number(sentAt),
      text: stored.slice(line.length),
    });
  }
}

/** Stores `replies` in place of the ones stored before. */
export function writeHeld(drafts: Drafts, draftKey: string, replies: readonly HeldReply[]): void {
  replies.forEach((reply, index) =>
    drafts.write(
      placeOf(draftKey, index),
      `${reply.messageId ?? "-"} ${reply.sentAtMs}\n${reply.text}`,
    ),
  );
  for (
    let index = replies.length;
    FIRST_LINE.test(drafts.read(placeOf(draftKey, index)));
    index += 1
  )
    drafts.write(placeOf(draftKey, index), "");
}
