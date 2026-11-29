// Whether the conversation's agents wait at the exchange budget (Lervo ADE rooms, "Bounds").
import type { ConversationItem } from "@lervo/session-host-contract";

/** The exchange budget that paused the agents, as the core's `room_paused` line names it. */
export interface RoomPause {
  readonly limit: number;
}

type Notice = Extract<ConversationItem, { kind: "lervo_notice" }>;

const isPause = (item: ConversationItem): item is Notice =>
  item.kind === "lervo_notice" && item.code === "room_paused";

/**
 * The pause the agents wait in: the newest `room_paused` line of any of the conversation's
 * sessions, when no owner's turn came after it. The core lifts the pause at the owner's next turn,
 * and until then the agents send each other nothing, so a quiet room read as a team that left
 * (2026-11-29). Null when the agents are not paused.
 */
export function roomPause(lanes: readonly (readonly ConversationItem[])[]): RoomPause | null {
  let pause: Notice | undefined;
  let ownerAt = -Infinity;
  for (const items of lanes) {
    const lanePause = items.findLast(isPause);
    if (
      lanePause !== undefined &&
      (pause === undefined || lanePause.createdAtMs > pause.createdAtMs)
    )
      pause = lanePause;
    const owner = items.findLast((item) => item.kind === "user_message");
    if (owner !== undefined) ownerAt = Math.max(ownerAt, owner.createdAtMs);
  }
  if (pause === undefined || ownerAt >= pause.createdAtMs) return null;
  const limit = Number(pause.parameters.limit);
  return { limit: Number.isFinite(limit) ? limit : 0 };
}
