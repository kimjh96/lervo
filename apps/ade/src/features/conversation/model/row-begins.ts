// When a reply an agent still writes gets its row.
import { ANSWER_HELD, type ConversationItem } from "@lervo/session-host-contract";

import { endsTurn, unwritten } from "./shown-items";

/**
 * Whether a message is one line, which is what a held turn is asked to end with (ADR-0985). It
 * reads the message's own line breaks, never its length or how it wraps, so the answer is the same
 * in every window.
 */
export const isOneLine = (text: string): boolean => !text.trim().includes("\n");

/**
 * The answers a hook held in the turn that the item at `at` of one session belongs to, or undefined
 * when it held none. An answer is what the agent said last before the mark, as `heldWords` takes it.
 */
function answersHeld(items: readonly ConversationItem[], at: number): string[] | undefined {
  let answers: string[] | undefined;
  let inTurn = true;
  let marked = false;
  for (let before = at - 1; before >= 0 && (inTurn || marked); before -= 1) {
    const item = items[before];
    if (item === undefined) break;
    if (item.kind === "user_message" || item.kind === "peer_message" || endsTurn(item))
      inTurn = false;
    else if (inTurn && item.kind === "lervo_notice" && item.code === ANSWER_HELD) {
      answers ??= [];
      marked = true;
    } else if (marked && item.kind === "agent_message" && !unwritten(item)) {
      answers?.push(item.text.trim());
      marked = false;
    }
  }
  return answers;
}

/**
 * Whether the item at `at` of one session's `items` has a row. A reply without words has none
 * (`unwritten`). Neither has a message still being written after a held answer while it may fold as
 * it ends (`heldWords`): while it is one line, and while all it says is how a held answer begins,
 * since it may turn out to be that answer again. A row before that is known would show words that
 * then fold away, or count a message that then leaves the count.
 *
 * An earlier page that brings the hold's mark while such a message is being written takes its row
 * until the message ends or says something else.
 */
export function hasRow(items: readonly ConversationItem[], at: number): boolean {
  const item = items[at];
  if (item === undefined || unwritten(item)) return false;
  if (item.kind !== "agent_message" || item.state === "complete") return true;
  const answers = answersHeld(items, at);
  if (answers === undefined) return true;
  const text = item.text.trim();
  return !isOneLine(text) && !answers.some((answer) => answer.startsWith(text));
}

/** The items of one session that have a row (`hasRow`); `items` itself when all do. */
export function withRows(items: readonly ConversationItem[]): readonly ConversationItem[] {
  const kept = items.filter((_, at) => hasRow(items, at));
  return kept.length === items.length ? items : kept;
}
