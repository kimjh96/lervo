import type { ConversationItem } from "@lervo/session-host-contract";

import { laneOf } from "./questions";
import { endsTurn, showsNothing } from "./shown-items";

/** A turn as the conversation names it: when its message was sent, and when the next one was. */
export interface TurnWindow {
  readonly startedAtMs: number;
  readonly endedAtMs?: number;
}

export interface TurnEnd {
  /** The item ID of the message that started the turn. */
  readonly turn: string;
  readonly window: TurnWindow;
  /** How long the turn took, from its message to its last item. */
  readonly elapsedMs: number;
}

/** Whether `item` asked with choices, so the person's next message answers it within the turn. */
function asksWithChoices(item: ConversationItem | undefined): boolean {
  return item?.kind === "question" && item.choices !== undefined;
}

/**
 * Where each finished turn of the conversation's own session ends, by item index. A room's
 * timeline interleaves its agents' sessions, and only the lead's turns get a line: a teammate's
 * records are kept by its own session, which the turn summary does not read, and a room shows no
 * message that started a teammate's turn, so its time could not be told (Orin, #1194). The lead's
 * items count on their own, so a teammate's items and marks never end the lead's turn.
 * A turn starts at a message the user sent, or after a mark at a delivered message (a
 * `peer_message`) or, where the timeline has none, at the first item that shows. It ends at the
 * last item that shows before the session host's `turn_ended` mark, where the agent stopped, so a
 * reply sent while the agent worked stays inside its turn (pli_f6518b82). Items before the first
 * mark, which a session host before the mark recorded, end a turn at the next message instead, and
 * the last turn ends at its last item only when nothing can follow it: `goesOn` says the agent
 * still works or a later page holds more, since the items' end is then not the conversation's end
 * and a line there would close again when the rest arrives. A turn that starts at an item
 * is named by it, so no two lines name one message. The answer to a question with choices goes on
 * with the turn that asked it. A line that shows nothing, such as the core's `work_mentions` after
 * a message, never ends a turn, so the summary stays with what shows.
 */
export function turnEnds(
  items: readonly ConversationItem[],
  goesOn: boolean,
): ReadonlyMap<number, TurnEnd> {
  const ends = new Map<number, TurnEnd>();
  const own = items.flatMap((item, index) => (laneOf(item.itemId) === "" ? [index] : []));
  laneEnds(items, own, goesOn, ends);
  return ends;
}

/**
 * The index of the first item whose turn line the items after `items` decide: it ends its turn if
 * nothing follows and goes on if more does, so a row of it would gain or lose its line when a later
 * page lands. Every item before it keeps its line whatever follows; `items.length` when none.
 */
export function undecidedLineFrom(items: readonly ConversationItem[]): number {
  const open = turnEnds(items, true);
  let from = items.length;
  for (const index of turnEnds(items, false).keys())
    if (!open.has(index)) from = Math.min(from, index);
  return from;
}

/** Where one session's turns end, among `items` at `indices`, into `ends`. */
function laneEnds(
  items: readonly ConversationItem[],
  indices: readonly number[],
  goesOn: boolean,
  ends: Map<number, TurnEnd>,
): void {
  const lane = indices.map((index) => items[index]!);
  const first = lane.findIndex(endsTurn);
  const markedFrom = first === -1 ? lane.length : first;
  let start: ConversationItem | undefined;
  let stopped = true;
  lane.forEach((item, at) => {
    if (endsTurn(item)) {
      stopped = true;
      return;
    }
    const marked = at > markedFrom;
    if (item.kind === "user_message" || (marked && stopped && item.kind === "peer_message")) {
      if (asksWithChoices(lane[at - 1])) return;
      if (!marked || stopped) start = item;
      stopped = false;
      return;
    }
    if (showsNothing(item)) return;
    if (marked && stopped) {
      start = item;
      stopped = false;
    }
    let after = at + 1;
    while (lane[after] !== undefined && showsNothing(lane[after]!) && !endsTurn(lane[after]))
      after += 1;
    const next = lane[after];
    const finished =
      next === undefined
        ? !goesOn
        : endsTurn(next) ||
          (at < markedFrom && next.kind === "user_message" && !asksWithChoices(item));
    if (start === undefined || !finished) return;
    ends.set(indices[at]!, {
      turn: start.itemId,
      elapsedMs: item.createdAtMs - start.createdAtMs,
      window:
        next === undefined
          ? { startedAtMs: start.createdAtMs }
          : { startedAtMs: start.createdAtMs, endedAtMs: next.createdAtMs },
    });
  });
}

/**
 * The replies sent at or after `since` that the agent has not answered yet: Claude Code reads a
 * reply sent during a turn between the turn's steps, so a reply waits until the agent's next item.
 */
export function queuedReplies(
  items: readonly ConversationItem[],
  since: number | null,
): ReadonlySet<string> {
  const waiting = new Set<string>();
  if (since === null) return waiting;
  for (const item of items) {
    if (item.kind === "user_message") {
      if (item.createdAtMs >= since) waiting.add(item.itemId);
    } else if (item.kind !== "lervo_notice") waiting.clear();
  }
  return waiting;
}
