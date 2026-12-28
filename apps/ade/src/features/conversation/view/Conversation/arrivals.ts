import { useRoomStore } from "../../model/room-store";
import { useConversationStore } from "../../model/store";

/**
 * Whether an item's row enters as a live arrival (ADE motion, "A message arrives live"): the lead's
 * and a joined agent's items do alike, and so does a reply the card just sent (`arriving`).
 */
export function useArrivals(arriving: ReadonlySet<string>): (itemId: string) => boolean {
  const ofLead = useConversationStore((store) => store.arrived);
  const ofJoined = useRoomStore((store) => store.arrived);
  return (itemId) => ofLead.has(itemId) || ofJoined.has(itemId) || arriving.has(itemId);
}
