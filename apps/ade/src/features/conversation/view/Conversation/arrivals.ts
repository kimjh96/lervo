import { useState } from "react";

import { useViewSeen } from "@lervo/ui";

import { useRoomStore } from "../../model/room-store";
import { useConversationStore } from "../../model/store";
import type { useConversationList } from "../conversation-list";

/**
 * Whether an item's row enters as a live arrival (ADE motion, "A message arrives live"): the lead's
 * and a joined agent's items do alike, and so do a reply the card just sent (`arriving`) and a line
 * that waited until the reader came to the end (`entered`, `WaitingLines`). An item that came while
 * the view waited unseen never does: it lies in its place as the view fades in, where its space
 * still opening pushed the messages that had begun to show (ADE motion, "Changing views").
 */
export function useArrivals(
  arriving: ReadonlySet<string>,
  entered: ReadonlySet<string>,
): (itemId: string) => boolean {
  const ofLead = useConversationStore((store) => store.arrived);
  const ofJoined = useRoomStore((store) => store.arrived);
  const unseen = useCameUnseen(ofLead, ofJoined);
  return (itemId) =>
    !unseen(itemId) &&
    (ofLead.has(itemId) || ofJoined.has(itemId) || arriving.has(itemId) || entered.has(itemId));
}

/** Whether an item came before the view was seen. */
function useCameUnseen(
  ofLead: ReadonlySet<string>,
  ofJoined: ReadonlySet<string>,
): (itemId: string) => boolean {
  const seen = useViewSeen();
  // What counted as arriving when the view was last unseen; an item stays in it until it entered.
  const [before, setBefore] = useState({ ofLead, ofJoined });
  const [waited, setWaited] = useState(!seen);
  if (!seen && (!waited || before.ofLead !== ofLead || before.ofJoined !== ofJoined)) {
    setWaited(true);
    setBefore({ ofLead, ofJoined });
  }
  return (itemId) =>
    !seen || (waited && (before.ofLead.has(itemId) || before.ofJoined.has(itemId)));
}

/**
 * Whether an item's speaker line may open its space. One that came to a row already there, with a
 * line that came late (`cameWith`, `DrawnLines`), moves as that line's row does.
 */
export function lineOpener(
  cameWith: ReadonlyMap<string, string>,
  arrives: (itemId: string) => boolean,
  { rows, shown, opens }: Pick<ReturnType<typeof useConversationList>, "rows" | "shown" | "opens">,
): (itemId: string) => boolean {
  return (itemId) => {
    const late = cameWith.get(itemId);
    if (late === undefined) return true;
    const row = rows.find(({ index }) => shown[index]?.itemId === late);
    return row !== undefined && arrives(late) && opens(row);
  };
}
