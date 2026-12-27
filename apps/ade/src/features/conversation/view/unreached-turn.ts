import { useEffect } from "react";

import { useDrafts } from "../../../ports";
import { outboxFor } from "../model/outboxes";
import { noteUnreached, useRoomStore } from "../model/room-store";

/**
 * Hands a first instruction that did not reach everyone it mentions to the reply card, which says
 * who lacks it and sends it to them again (Lervo ADE rooms, "Routing"). It also takes one noted
 * while the conversation is open.
 */
export function useUnreachedTurn(workspaceId: string | null, draftKey: string | undefined): void {
  const drafts = useDrafts();
  const turn = useRoomStore((store) =>
    workspaceId === null ? undefined : store.unreached[workspaceId],
  );
  useEffect(() => {
    if (workspaceId === null || turn === undefined) return;
    // A second run of this effect finds the store empty and adds nothing.
    if (useRoomStore.getState().unreached[workspaceId] !== turn) return;
    noteUnreached(workspaceId, null);
    outboxFor(drafts, draftKey).takeOver(turn);
  }, [drafts, draftKey, workspaceId, turn]);
}
