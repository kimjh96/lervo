import type { ConversationItem } from "@lervo/session-host-contract";

/**
 * The room the list keeps below its end for the rows it owes the reader (`Held.owed`): each row's
 * height as the list last measured it, or as it estimated the row it never measured. The list lays
 * out from its end, so rows dropped below the reader moved every row they read by their height;
 * the room stands where they stood, so nothing the reader reads moves, and each row a later page
 * brings back takes its room again (pli_3245e595).
 */
export function laterRoom(
  owed: readonly ConversationItem[],
  size: (item: ConversationItem) => number,
): number {
  let room = 0;
  for (const item of owed) room += size(item);
  return room;
}
