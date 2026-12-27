// Since when the replies wait in each session of the open conversation, while its agents' turns run.
import { useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { runsTurn, useWorkspaceStore } from "../../../workspaces";
import { LEAD_LANE } from "../../model/questions";
import { useRoomStore } from "../../model/room-store";
import { NOTHING_QUEUED, replied, stillQueued } from "../../model/turns";

/** How far before the send a reply's item may be stamped, by the core's clock. */
const QUEUED_SKEW_MS = 1_000;

/**
 * Since when the replies wait in each session of `conversation` whose agent's turn ran as they were
 * sent: such a reply waits for that agent's next step, and at the latest until its turn ends or the
 * conversation changes. It resets during render. `markQueued` marks a reply sent now; one that still
 * goes out for a conversation the person left marks nothing in the one they opened.
 *
 * A wait asks its own session whether the turn runs, not the room's members: they empty and come
 * back whenever the room follows its sessions anew, while each agent works on (pli_2c795879).
 */
export function useQueuedSince(conversation: object, leadSessionId: string | null) {
  const [queued, setQueued] = useState({ conversation, since: NOTHING_QUEUED });
  const kept = queued.conversation === conversation ? queued.since : NOTHING_QUEUED;
  // The sessions' names alone: a lane is a new value for each piece of text that grows in it.
  const members = useRoomStore(useShallow((store) => Object.keys(store.members)));
  const running = useWorkspaceStore(
    useShallow((store) =>
      [...new Set([LEAD_LANE, ...members, ...kept.keys()])].filter((lane) => {
        const sessionId = lane === LEAD_LANE ? leadSessionId : lane;
        return sessionId !== null && runsTurn(store.statuses[sessionId]);
      }),
    ),
  );
  const since = stillQueued(kept, running);
  if (queued.conversation !== conversation || queued.since !== since)
    setQueued({ conversation, since });
  const markQueued = () =>
    setQueued((current) =>
      current.conversation === conversation
        ? { conversation, since: replied(since, running, Date.now() - QUEUED_SKEW_MS) }
        : current,
    );
  return [since, markQueued] as const;
}
