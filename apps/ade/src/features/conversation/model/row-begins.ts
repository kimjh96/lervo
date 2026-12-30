// When a reply an agent still writes gets its row.
import { ANSWER_HELD, type ConversationItem } from "@lervo/session-host-contract";

import { endsTurn, unwritten } from "./shown-items";

/**
 * Whether a message is one line, which is what a held turn is asked to end with (ADR-0985). It
 * reads the message's own line breaks, never its length or how it wraps, so the answer is the same
 * in every window.
 */
export const isOneLine = (text: string): boolean => !text.trim().includes("\n");

/** Whether a hook held an answer of the turn that the item at `at` of one session belongs to. */
function followsHold(items: readonly ConversationItem[], at: number): boolean {
  for (let before = at - 1; before >= 0; before -= 1) {
    const item = items[before];
    if (item?.kind === "user_message" || item?.kind === "peer_message" || endsTurn(item))
      return false;
    if (item?.kind === "lervo_notice" && item.code === ANSWER_HELD) return true;
  }
  return false;
}

/**
 * Whether the item at `at` of one session's `items` has a row. A reply without words has none
 * (`unwritten`). Neither has a line still being written after a held answer: it folds if it ends as
 * one line and shows if a second follows (`heldWords`), so a row before that would show words that
 * then fold away, or count a message that then leaves the count.
 *
 * An earlier page that brings the hold's mark while such a line is being written takes its row
 * until the line ends or a second follows.
 */
export function hasRow(items: readonly ConversationItem[], at: number): boolean {
  const item = items[at];
  if (item === undefined || unwritten(item)) return false;
  if (item.kind !== "agent_message" || item.state === "complete") return true;
  return !isOneLine(item.text) || !followsHold(items, at);
}

/** The items of one session that have a row (`hasRow`); `items` itself when all do. */
export function withRows(items: readonly ConversationItem[]): readonly ConversationItem[] {
  const kept = items.filter((_, at) => hasRow(items, at));
  return kept.length === items.length ? items : kept;
}
