import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { useAgentStore } from "../../agents";
import { mentionJudgments } from "../model/mention-judgments";
import { DrawnLines } from "../model/drawn-lines";
import { KeptPlaces } from "../model/kept-places";
import { NOTHING_SENT } from "../model/outbox-state";
import { passedReplies } from "../model/outgoing-rows";
import type { ReplyOutbox } from "../model/reply-outbox";
import { type LaneItems, namedChanges, recordedSender, roomView } from "../model/room";
import { useRoomStore } from "../model/room-store";
import { useConversationStore } from "../model/store";
import { type ReadersPlace, WaitingLines } from "../model/waiting-lines";
import { emptyWindow } from "../model/window";
import { useLateLineRecord } from "./late-line-record";
import { useLeadRows, useMemberRows } from "./window-rows";

/**
 * Whether an item just came live into the open conversation. Asked as its row first shows, before the
 * store counts it as entered.
 */
function cameLive(itemId: string): boolean {
  const { arrived, paged } = useConversationStore.getState();
  return (arrived.has(itemId) && !paged.has(itemId)) || useRoomStore.getState().arrived.has(itemId);
}

/** The lanes of a conversation that shows none of its rows yet. */
const NO_LANES: ReturnType<typeof useMemberRows> = [];

/**
 * A conversation with joined agents as one timeline of their sessions (Lervo ADE rooms). One that
 * still opens has no rows until each session it opens with is read. The list tells it where the
 * reader `stands`, and a jump to the end lets in what waits (`WaitingLines`). A line shown stays where
 * it is, a message sent through `outbox` too as the session's copy comes (`KeptPlaces`).
 */
export function useTimeline(opening: boolean, outbox: ReplyOutbox | undefined) {
  const leadRows = useLeadRows();
  const memberRows = useMemberRows();
  const lead = opening ? emptyWindow : leadRows;
  const members = opening ? NO_LANES : memberRows;
  const leadAgentId = useRoomStore((store) => store.leadAgentId);
  const listed = useAgentStore(useShallow((store) => store.agents.map((agent) => agent.agentId)));
  const [named] = useState<LaneItems>(() => new WeakMap());
  const [drawn] = useState(() => new DrawnLines());
  const [waiting] = useState(() => new WaitingLines());
  const [places] = useState(() => new KeptPlaces());
  const { replies, rows } = useStore(outbox?.store ?? NOTHING_SENT);
  const passed = useMemo(
    () => passedReplies(replies, leadAgentId, lead, members),
    [replies, leadAgentId, lead, members],
  );
  useEffect(() => outbox?.pass(passed), [outbox, passed]);
  // Those that passed leave in the commit that finds them, before the outbox hears of it.
  const inReach = useMemo(
    () => (passed.length === 0 ? replies : replies.filter((reply) => !passed.includes(reply))),
    [replies, passed],
  );
  const [admitted, admit] = useReducer((times: number) => times + 1, 0);
  const view = useMemo(() => {
    places.takes({
      replies: inReach,
      rows,
      shows: !opening && !lead.hasLater,
      cameLive,
    });
    const view = roomView(
      lead,
      leadAgentId,
      members,
      recordedSender,
      named,
      drawn,
      waiting,
      places,
    );
    // Each agent message's mentions as the core judged them; a lead's item has no speaker of its
    // own when no agent joined.
    const senderOf = (itemId: string) => view.speakers.get(itemId) ?? leadAgentId;
    const judgments = mentionJudgments(view.window.items, senderOf);
    return { ...view, judgments };
    // Worked out again for `admitted`: `waiting` then knows of another place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, lead, leadAgentId, members, named, drawn, waiting, places, inReach, rows, admitted]);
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
  return useMemo(
    () => ({ ...view, inReach, changes, stands, letIn }),
    [view, inReach, changes, stands, letIn],
  );
}
