import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { useAgentStore } from "../../agents";
import { mentionJudgments } from "../model/mention-judgments";
import { namedChanges, roomView } from "../model/room";
import { useRoomStore } from "../model/room-store";
import { emptyWindow } from "../model/window";
import { useLeadRows, useMemberRows } from "./window-rows";

/** The lanes of a conversation that shows none of its rows yet. */
const NO_LANES: ReturnType<typeof useMemberRows> = [];

/**
 * A conversation with joined agents as one timeline of their sessions (Lervo ADE rooms). One that
 * still opens has no rows until each session it opens with is read.
 */
export function useTimeline(opening: boolean) {
  const leadRows = useLeadRows();
  const memberRows = useMemberRows();
  const lead = opening ? emptyWindow : leadRows;
  const members = opening ? NO_LANES : memberRows;
  const leadAgentId = useRoomStore((store) => store.leadAgentId);
  const listed = useAgentStore(useShallow((store) => store.agents.map((agent) => agent.agentId)));
  const view = useMemo(() => {
    const view = roomView(lead, leadAgentId, members);
    // Each agent message's mentions as the core judged them; a lead's item has no speaker of its
    // own when no agent joined.
    const senderOf = (itemId: string) => view.speakers.get(itemId) ?? leadAgentId;
    const judgments = mentionJudgments(view.window.items, senderOf);
    return { ...view, judgments };
  }, [lead, leadAgentId, members]);
  const changes = useMemo(() => namedChanges(view, listed), [view, listed]);
  return useMemo(() => ({ ...view, changes, listed }), [view, changes, listed]);
}

/** What a row reads of the timeline it stands in. */
export type RowTimeline = Pick<
  ReturnType<typeof useTimeline>,
  "changes" | "speakers" | "judgments"
>;
