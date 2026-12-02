// Who is on the conversation's working line, and the work left in the background (Lervo ADE rooms,
// "The working line").
import { useIntl } from "react-intl";

import { useAgentStore } from "../../agents";
import { useWorkspaceStore, visibleStatus } from "../../workspaces";
import { activityOf, onWorkingLine } from "../model/activity";
import { backgroundLineOf } from "../model/background-line";
import { useRoomStore } from "../model/room-store";
import { useConversationStore } from "../model/store";
import { type LineAgent, turnStartedAt } from "../model/working-line";
import type { LeadActivity } from "./lead-activity";
import { activityGroup, activityText } from "./messages";

/**
 * The working line's people: the lead and each agent that joined, with what each does, waits on,
 * or left running. An agent the shown team does not name stays off the line.
 */
export function useConversationLine(input: {
  sessionId: string | null;
  leadAgentId: string | null;
}) {
  const { sessionId, leadAgentId } = input;
  const intl = useIntl();
  const lanes = useRoomStore((store) => store.members);
  const statuses = useWorkspaceStore((store) => store.statuses);
  const activities = useWorkspaceStore((store) => store.activities);
  const backgrounds = useWorkspaceStore((store) => store.backgrounds);
  const agents = useAgentStore((store) => store.agents);
  const leadItems = useConversationStore((store) => store.window.items);
  const nameOf = (agentId: string | null) =>
    agents.find((agent) => agent.agentId === agentId)?.displayName ?? null;
  const leadName = nameOf(leadAgentId);
  return {
    /**
     * The work the conversation's agents left running after their turns: the lead's, then each
     * joined agent's, or null when none runs.
     */
    background: backgroundLineOf([
      ...(sessionId === null
        ? []
        : [
            {
              agentId: leadAgentId ?? "",
              name: leadName,
              working: visibleStatus(statuses[sessionId]) === "working",
              background: backgrounds[sessionId],
            },
          ]),
      ...Object.values(lanes).map((lane) => ({
        agentId: lane.agentId,
        name: nameOf(lane.agentId),
        working: visibleStatus(statuses[lane.sessionId]) === "working",
        background: backgrounds[lane.sessionId],
      })),
    ]),
    /**
     * The agents on the working line: the lead, while it works or waits on the owner, then each
     * joined agent that works or waits on the owner (Lervo ADE rooms, "The working line").
     */
    lineAgents: (lead: LeadActivity | null): LineAgent[] => {
      const needsYou = intl.formatMessage({ id: "conversation.working.needsYou" });
      const leadWaits = sessionId !== null && visibleStatus(statuses[sessionId]) === "needsYou";
      const first: LineAgent[] =
        lead === null && !leadWaits
          ? []
          : [
              {
                agentId: leadAgentId ?? "",
                name: leadName,
                lead: true,
                needsYou: lead === null,
                retrying: lead?.retrying ?? false,
                activity: lead?.text ?? needsYou,
                group: lead?.group ?? needsYou,
                startedAtMs: turnStartedAt(leadItems),
              },
            ];
      const members = Object.values(lanes).flatMap((lane): LineAgent[] => {
        const status = statuses[lane.sessionId];
        const session = activities[lane.sessionId];
        const waits = visibleStatus(status) === "needsYou";
        if (!waits && !onWorkingLine(status, session)) return [];
        const doing = activityOf(lane.window, session);
        return [
          {
            agentId: lane.agentId,
            name: nameOf(lane.agentId),
            lead: false,
            needsYou: waits,
            retrying: !waits && doing.kind === "retrying",
            activity: waits ? needsYou : activityText(intl, doing),
            group: waits ? needsYou : activityGroup(intl, doing),
            startedAtMs: turnStartedAt(lane.window.items),
          },
        ];
      });
      return [...first, ...members];
    },
  };
}
