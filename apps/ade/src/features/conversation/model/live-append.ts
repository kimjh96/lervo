import type { ConversationItem } from "@lervo/session-host-contract";

import { unwritten } from "./shown-items";
import { FIRST_MESSAGE_ID } from "./stand-in";
import { applyAppended, applyDelta, type ConversationWindow } from "./window";

/** The window after live items appended, with the items that arrive and so animate. */
export interface LiveAppend {
  readonly window: ConversationWindow;
  readonly arrived: ReadonlySet<string>;
  /** The items that arrived with this append, whose entrance is forgotten once it played. */
  readonly added: readonly string[];
}

/**
 * The items of `ids` that have a row in `after` and had none in `before`: new ones, and replies
 * whose first words came. A reply without words has no row (`unwritten`), so it arrives with them.
 */
export function rowsBegun(
  before: ConversationWindow,
  after: ConversationWindow,
  ids: Iterable<string>,
): string[] {
  const asked = new Set(ids);
  const rows = (window: ConversationWindow) =>
    window.items.filter((item) => asked.has(item.itemId) && !unwritten(item));
  const had = new Set(rows(before).map((item) => item.itemId));
  return rows(after)
    .map((item) => item.itemId)
    .filter((itemId) => !had.has(itemId));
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
  const next = applyAppended(shown, items);
  const kept = new Set(next.items.map((item) => item.itemId));
  const stillArrived = new Set([...arrived].filter((itemId) => kept.has(itemId)));
  const added = rowsBegun(
    shown,
    next,
    items.filter((item) => item !== replacing).map((item) => item.itemId),
  );
  return { window: next, arrived: new Set([...stillArrived, ...added]), added };
}

/**
 * Adds a frame's streamed text, by item, to the window it shows. A reply whose first words are in
 * it arrives, when the person watches (`watched`).
 */
export function growLive(
  window: ConversationWindow,
  arrived: ReadonlySet<string>,
  deltas: ReadonlyMap<string, string>,
  watched: boolean,
): LiveAppend {
  let next = window;
  for (const [itemId, text] of deltas) next = applyDelta(next, itemId, text);
  const added = watched ? rowsBegun(window, next, deltas.keys()) : [];
  return {
    window: next,
    arrived: added.length === 0 ? arrived : new Set([...arrived, ...added]),
    added,
  };
}
