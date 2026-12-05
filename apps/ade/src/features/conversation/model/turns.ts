import type { ConversationItem } from "@lervo/session-host-contract";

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
 * Where each finished turn ends, by item index. A turn starts at a message the user sent and ends
 * at the last item that shows before the session host's `turn_ended` mark, where the agent
 * stopped, so a reply sent while the agent worked stays inside its turn (pli_f6518b82). Items
 * before the window's first mark, which a session host before the mark recorded, end a turn at the
 * next message instead, and the last turn ends at its last item once the agent stopped working.
 * Work after a mark and before the next message, such as a turn the core started by itself, has no
 * message of its own and ends no turn, so no two lines name one message.
 * The answer to a question with choices goes on with the turn that asked it. A line that shows
 * nothing, such as the core's `work_mentions` after a message, never ends a turn, so the summary
 * stays with what shows.
 */
export function turnEnds(
  items: readonly ConversationItem[],
  turnOpen: boolean,
): ReadonlyMap<number, TurnEnd> {
  const ends = new Map<number, TurnEnd>();
  const first = items.findIndex(endsTurn);
  const markedFrom = first === -1 ? items.length : first;
  let start: ConversationItem | undefined;
  let stopped = true;
  items.forEach((item, index) => {
    if (endsTurn(item)) {
      stopped = true;
      return;
    }
    if (index > markedFrom && stopped && item.kind !== "user_message") return;
    if (item.kind === "user_message") {
      if (asksWithChoices(items[index - 1])) return;
      if (index < markedFrom || stopped) start = item;
      stopped = false;
      return;
    }
    if (showsNothing(item)) return;
    let after = index + 1;
    while (items[after] !== undefined && showsNothing(items[after]!) && !endsTurn(items[after]))
      after += 1;
    const next = items[after];
    const finished =
      next === undefined
        ? !turnOpen
        : endsTurn(next) ||
          (index < markedFrom && next.kind === "user_message" && !asksWithChoices(item));
    if (start === undefined || !finished) return;
    ends.set(index, {
      turn: start.itemId,
      elapsedMs: item.createdAtMs - start.createdAtMs,
      window:
        next === undefined
          ? { startedAtMs: start.createdAtMs }
          : { startedAtMs: start.createdAtMs, endedAtMs: next.createdAtMs },
    });
  });
  return ends;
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
