import { laneOf } from "./questions";
import { type RoomView, spokenByAgent } from "./room";

/**
 * The replies sent at or after `since` that an agent they went to has not answered yet, by the item
 * the timeline shows. Claude Code reads a reply sent during a turn between the turn's steps, so a
 * reply waits in its session until that session's agent says or does something. What another agent
 * says, or sends into the session, answers nothing (pli_8bfa64e0).
 */
export function queuedReplies(
  room: Pick<RoomView, "lanes" | "copies">,
  since: number | null,
): ReadonlySet<string> {
  if (since === null) return new Set();
  const waiting = new Map<string, string[]>();
  for (const item of room.lanes) {
    const lane = laneOf(item.itemId);
    if (spokenByAgent(item)) waiting.delete(lane);
    else if (item.kind === "user_message" && item.createdAtMs >= since)
      waiting.set(lane, [
        ...(waiting.get(lane) ?? []),
        room.copies.get(item.itemId) ?? item.itemId,
      ]);
  }
  return new Set([...waiting.values()].flat());
}
