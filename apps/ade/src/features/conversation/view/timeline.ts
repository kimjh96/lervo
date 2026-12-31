import { useCallback, useMemo, useReducer, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { useAgentStore } from "../../agents";
import { mentionJudgments } from "../model/mention-judgments";
import { DrawnLines } from "../model/drawn-lines";
import { type LaneItems, namedChanges, recordedSender, roomView } from "../model/room";
import { useRoomStore } from "../model/room-store";
import { type ReadersPlace, WaitingLines } from "../model/waiting-lines";
import { emptyWindow } from "../model/window";
import { useLateLineRecord } from "./late-line-record";
import { useLeadRows, useMemberRows } from "./window-rows";

/** The lanes of a conversation that shows none of its rows yet. */
const NO_LANES: ReturnType<typeof useMemberRows> = [];

/**
 * A conversation with joined agents as one timeline of their sessions (Lervo ADE rooms). One that
 * still opens has no rows until each session it opens with is read. The list tells it where the
 * reader `stands`, and a jump to the end lets in what waits (`WaitingLines`).
 */
export function useTimeline(opening: boolean) {
  const leadRows = useLeadRows();
  const memberRows = useMemberRows();
  const lead = opening ? emptyWindow : leadRows;
  const members = opening ? NO_LANES : memberRows;
  const leadAgentId = useRoomStore((store) => store.leadAgentId);
  const listed = useAgentStore(useShallow((store) => store.agents.map((agent) => agent.agentId)));
  const [named] = useState<LaneItems>(() => new WeakMap());
  const [drawn] = useState(() => new DrawnLines());
  const [waiting] = useState(() => new WaitingLines());
  const [admitted, admit] = useReducer((times: number) => times + 1, 0);
  const view = useMemo(() => {
    const view = roomView(lead, leadAgentId, members, recordedSender, named, drawn, waiting);
    // Each agent message's mentions as the core judged them; a lead's item has no speaker of its
    // own when no agent joined.
    const senderOf = (itemId: string) => view.speakers.get(itemId) ?? leadAgentId;
    const judgments = mentionJudgments(view.window.items, senderOf);
    return { ...view, judgments };
    // Worked out again for `admitted`: `waiting` then knows of another place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead, leadAgentId, members, named, drawn, waiting, admitted]);
  useLateLineRecord(waiting, view.lanes);
  const changes = useMemo(() => namedChanges(view, listed), [view, listed]);
  const stands = useCallback(
    (place: ReadersPlace) => {
      if (waiting.stands(place)) admit();
    },
    [waiting],
  );
  const letIn = useCallback(
    (reaches: boolean) => {
      if (waiting.letIn(reaches)) admit();
    },
    [waiting],
  );
  return useMemo(() => ({ ...view, changes, stands, letIn }), [view, changes, stands, letIn]);
}
