// A joined agent's reply in the main area harness, and how often the view took new rows and the
// workspace around it drew again: what `scripts/grown-text-checks.mjs` reads. A reply that grows
// shows its text in its own row, the lead's and a joined agent's alike, and neither happens while
// it does (ADE convention, "Performance"; pli_06976a54).
import { useEffect } from "react";

import { useRoomStore } from "../../../src/features/conversation/model/room-store";
import { applyDelta, emptyWindow } from "../../../src/features/conversation/model/window";
import { useLeadRows, useMemberRows } from "../../../src/features/conversation/view/window-rows";

const LEAD = "agt_harness";
const MEMBER = { agentId: "agt_joined", sessionId: "ses_joined" };
const REPLY = "itm_joined";

/** How often the lead's and the joined agents' rows became new values, and the workspace drew. */
const taken = { lead: 0, members: 0, workspace: 0 };

/** Reads the rows as the conversation does, and counts each time they are new; it shows nothing. */
export function RowReads(): null {
  const lead = useLeadRows();
  const members = useMemberRows();
  useEffect(() => void (taken.lead += 1), [lead]);
  useEffect(() => void (taken.members += 1), [members]);
  return null;
}

/** Counts each time the workspace that calls it draws. */
export function useDrawCount(): void {
  useEffect(() => void (taken.workspace += 1));
}

/** How often the rows became new values, and the workspace drew, so far. */
export const rowsTaken = () => ({ ...taken });

/** An agent joins the conversation with a reply under way that says `text`, `at` its time. */
export function joinReplying(text: string, at: number): void {
  const reply = {
    kind: "agent_message",
    itemId: REPLY,
    createdAtMs: at,
    state: "streaming",
    text,
  } as const;
  useRoomStore.setState({
    leadAgentId: LEAD,
    members: { [MEMBER.sessionId]: { ...MEMBER, window: { ...emptyWindow, items: [reply] } } },
  });
}

/** Adds `text` to the joined agent's reply, as a delta of its session does. */
export function growJoined(text: string): void {
  const lane = useRoomStore.getState().members[MEMBER.sessionId];
  if (lane === undefined) throw new Error("no agent joined");
  useRoomStore.setState({
    members: { [MEMBER.sessionId]: { ...lane, window: applyDelta(lane.window, REPLY, text) } },
    grownAt: { [`${MEMBER.sessionId}:${REPLY}`]: performance.now() },
  });
}
