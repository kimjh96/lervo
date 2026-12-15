import type { ConversationItem } from "@lervo/session-host-contract";

import { FIRST_MESSAGE_ID } from "./stand-in";
import { applyAppended, type ConversationWindow } from "./window";

/** The window after live items appended, with the items that arrive and so animate. */
export interface LiveAppend {
  readonly window: ConversationWindow;
  readonly arrived: ReadonlySet<string>;
  /** The items that arrived with this append, whose entrance is forgotten once it played. */
  readonly added: readonly string[];
}

/**
 * Appends a session's live items to the window it shows. The session's copy of the first message
 * replaces the stand-in in place, without arriving. Only items still in the window can animate,
 * so the arrived set stays within the window's bound.
 */
export function appendLive(
  window: ConversationWindow,
  arrived: ReadonlySet<string>,
  items: readonly ConversationItem[],
): LiveAppend {
  const standIn = window.items.find((item) => item.itemId === FIRST_MESSAGE_ID);
  const replacing =
    standIn !== undefined &&
    "text" in standIn &&
    items.find((item) => item.kind === "user_message" && item.text === standIn.text);
  const shown = replacing
    ? { ...window, items: window.items.filter((item) => item.itemId !== FIRST_MESSAGE_ID) }
    : window;
  const known = new Set(shown.items.map((item) => item.itemId));
  const next = applyAppended(shown, items);
  const kept = new Set(next.items.map((item) => item.itemId));
  const stillArrived = new Set([...arrived].filter((itemId) => kept.has(itemId)));
  const added: string[] = [];
  for (const item of items)
    if (!known.has(item.itemId) && item !== replacing && kept.has(item.itemId)) {
      stillArrived.add(item.itemId);
      added.push(item.itemId);
    }
  return { window: next, arrived: stillArrived, added };
}
