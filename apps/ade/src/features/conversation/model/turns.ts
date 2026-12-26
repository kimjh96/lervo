import { laneOf } from "./questions";
import { type RoomView, spokenByAgent } from "./room";

/**
 * Since when the replies in each agent's session wait, by its lane (`laneOf`), for the agents whose
 * turn was running when the owner replied. The first reply of a turn sets the time and a later one
 * leaves it, so every reply of the turn keeps its wait; each agent's own turn ends it.
 */
export type QueuedSince = ReadonlyMap<string, number>;

/** No reply waits. */
export const NOTHING_QUEUED: QueuedSince = new Map();

/** The waits once the owner replied at `at`, while the turns of the `running` lanes ran. */
export function replied(since: QueuedSince, running: readonly string[], at: number): QueuedSince {
  return new Map([...running.map((lane) => [lane, at] as const), ...since]);
}

/** The waits of the lanes whose turns still run: the same map when every one of them does. */
export function stillQueued(since: QueuedSince, running: readonly string[]): QueuedSince {
  const left = [...since].filter(([lane]) => running.includes(lane));
  return left.length === since.size ? since : new Map(left);
}

/**
 * The replies that an agent they went to has not answered yet, by the item the timeline shows.
 * Claude Code reads a reply sent during a turn between the turn's steps, so a reply waits in its
 * session until that session's agent says or does something. What another agent says, or sends into
 * the session, answers nothing (pli_8bfa64e0).
 */
export function queuedReplies(
  room: Pick<RoomView, "lanes" | "copies">,
  since: QueuedSince,
): ReadonlySet<string> {
  if (since.size === 0) return new Set();
  const waiting = new Map<string, string[]>();
  for (const item of room.lanes) {
    const lane = laneOf(item.itemId);
    if (spokenByAgent(item)) waiting.delete(lane);
    else if (item.kind === "user_message" && item.createdAtMs >= (since.get(lane) ?? Infinity))
      waiting.set(lane, [
        ...(waiting.get(lane) ?? []),
        room.copies.get(item.itemId) ?? item.itemId,
      ]);
  }
  return new Set([...waiting.values()].flat());
}
