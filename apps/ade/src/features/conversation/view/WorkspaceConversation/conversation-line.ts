// Who is on the conversation's working line, and what each does (Lervo ADE rooms, "The working
// line").
import { useIntl } from "react-intl";

import { useAgentStore } from "../../../agents";
import { sessionsOf, tasksOf, useWorkspaceStore, waitsOf, workState } from "../../../workspaces";
import { activityOf, onWorkingLine } from "../../model/activity";
import { useConversationStore } from "../../model/store";
import { type LineAgent, turnStartedAt } from "../../model/working-line";
import type { LeadActivity } from "./lead-activity";
import { activityText } from "../messages";
import { useMemberRows } from "../window-rows";

/**
 * The agents on the working line: the lead, then each agent that joined, while it needs the owner,
 * works, or waits for what it handed Lervo. What an agent does in its turn is said as it goes on;
 * one whose turn ended while its work runs reads as working (`workState`).
 */
export function useConversationLine(input: {
  workspaceId: string | null;
  sessionId: string | null;
  /** What the lead does in its turn, or around it; null when it does nothing there. */
  lead: LeadActivity | null;
}): LineAgent[] {
  const { workspaceId, sessionId } = input;
  const intl = useIntl();
  const lanes = useMemberRows();
  const live = useLiveSessions();
  const activities = useWorkspaceStore((store) => store.activities);
  const workspace = useWorkspaceStore((store) =>
    store.workspaces.find((candidate) => candidate.workspaceId === workspaceId),
  );
  const agents = useAgentStore((store) => store.agents);
  const leadItems = useConversationStore((store) => store.window.items);
  const waitsIn = new Map(
    (workspace === undefined ? [] : sessionsOf(workspace)).map((session) => [
      session.sessionId,
      session.waits,
    ]),
  );
  const words = {
    needsYou: intl.formatMessage({ id: "conversation.working.needsYou" }),
    working: intl.formatMessage({ id: "conversation.status.working" }),
    waiting: intl.formatMessage({ id: "conversation.status.waiting" }),
  };
  /** The agent as the line shows it, or none while it does nothing. */
  const entry = (
    agent: { agentId: string | null; sessionId: string | null; lead: boolean },
    doing: LeadActivity | null,
    items: Parameters<typeof turnStartedAt>[0],
  ): LineAgent[] => {
    const session = {
      sessionId: agent.sessionId ?? "",
      waits: waitsIn.get(agent.sessionId ?? ""),
    };
    const state = doing === null ? workState(session, live) : "working";
    if (state === null) return [];
    const background = live.backgrounds[session.sessionId];
    return [
      {
        agentId: agent.agentId ?? "",
        name: agents.find((known) => known.agentId === agent.agentId)?.displayName ?? null,
        lead: agent.lead,
        state,
        retrying: doing?.retrying ?? false,
        activity: doing?.text ?? words[state],
        // An agent that asks the owner is in its turn still.
        startedAtMs: doing !== null || state === "needsYou" ? turnStartedAt(items) : null,
        tasks: tasksOf(session, background),
        unconfirmed: background?.unconfirmed === true,
        waits: waitsOf(session),
      },
    ];
  };
  return [
    ...entry({ agentId: workspace?.agentId ?? null, sessionId, lead: true }, input.lead, leadItems),
    ...lanes.flatMap((lane) => {
      const session = activities[lane.sessionId];
      const doing = activityOf(lane.window, session);
      const turn = onWorkingLine(live.statuses[lane.sessionId], session)
        ? { text: activityText(intl, doing), retrying: doing.kind === "retrying" }
        : null;
      return entry({ ...lane, lead: false }, turn, lane.window.items);
    }),
  ];
}

/** What the session host last said of every session. */
function useLiveSessions() {
  const statuses = useWorkspaceStore((store) => store.statuses);
  const backgrounds = useWorkspaceStore((store) => store.backgrounds);
  return { statuses, backgrounds };
}
