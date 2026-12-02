// Whether the conversation's agents stand stopped in a loop (Lervo ADE rooms, "Bounds").
import type { ConversationItem } from "@lervo/session-host-contract";

/** The loop that stopped the agents, as the core's `room_paused` line names it. */
export interface RoomPause {
  /** The agent that got the loop's summary and decides; null from a core that names no one. */
  readonly decider: string | null;
}

type Notice = Extract<ConversationItem, { kind: "lervo_notice" }>;

const isPause = (item: ConversationItem): item is Notice =>
  item.kind === "lervo_notice" && item.code === "room_paused";

const isResume = (item: ConversationItem): boolean =>
  item.kind === "lervo_notice" && item.code === "room_exchange_resumed";

const isOwner = (item: ConversationItem): boolean => item.kind === "user_message";

/**
 * The loop the agents stand stopped in: the newest `room_paused` line of any of the conversation's
 * sessions, when neither an owner's turn nor a `room_exchange_resumed` line came after it. The core
 * holds the loop's deliveries until the owner's next turn or the product owner resumes it, so a
 * quiet room read as a team that left (2026-11-29). Null when no loop is stopped.
 */
export function roomPause(lanes: readonly (readonly ConversationItem[])[]): RoomPause | null {
  let pause: Notice | undefined;
  let liftedAt = -Infinity;
  for (const items of lanes) {
    const lanePause = items.findLast(isPause);
    if (
      lanePause !== undefined &&
      (pause === undefined || lanePause.createdAtMs > pause.createdAtMs)
    )
      pause = lanePause;
    for (const lifted of [items.findLast(isOwner), items.findLast(isResume)])
      if (lifted !== undefined) liftedAt = Math.max(liftedAt, lifted.createdAtMs);
  }
  if (pause === undefined || liftedAt >= pause.createdAtMs) return null;
  const decider = pause.parameters.decider;
  return { decider: typeof decider === "string" && decider !== "" ? decider : null };
}
