import type { ConversationItem } from "@lervo/session-host-contract";

export type Notice = Extract<ConversationItem, { kind: "lervo_notice" }>;

/** Whether the item is the room line of an agent whose session failed at start. */
export function isStartFailedLine(item: Notice): boolean {
  return item.code === "room_delivery_failed" && item.parameters.stage === "start";
}
