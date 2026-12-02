// The conversation's agents beyond its lead, as the conversation view uses them (Lervo ADE rooms).
import { useEffect, useMemo, useRef } from "react";
import { useIntl } from "react-intl";

import type { ApplicationCommands, SessionHost } from "../../../ports";
import { useAgentStore } from "../../agents";
import { backgroundLineOf } from "../model/background-line";
import { useWorkspaceStore, visibleStatus } from "../../workspaces";
import { activityOf, onWorkingLine } from "../model/activity";
import { mentionablesOf } from "../model/mentionables";
import { loadRoomAnswers } from "../model/room-answers";
import { RoomMembers } from "../model/room-members";
import { roomPause } from "../model/room-pause";
import { routeTurn } from "../model/room-routing";
import { useRoomStore } from "../model/room-store";
import { useConversationStore } from "../model/store";
import { workingLineOf } from "../model/working-line";
import { activityText, grouped } from "./messages";

/**
 * A conversation's room: it follows each joined agent's session, refreshes the list when an agent
 * joins, offers the agents the reply card's `@` mentions, routes the owner's mentions, and names
 * each working agent on the working line, and says when the agents wait at the exchange budget.
 * Without a core that holds rooms, it does nothing.
 */
export function useRoom(input: {
  host: SessionHost;
  commands: ApplicationCommands;
  workspaceId: string | null;
  sessionId: string | null;
}) {
  const { host, commands, workspaceId, sessionId } = input;
  const intl = useIntl();
  const coreRooms = useWorkspaceStore(
    (store) => store.advertisedCommands?.includes("room.route") === true,
  );
  const workspace = useWorkspaceStore((store) =>
    store.workspaces.find((candidate) => candidate.workspaceId === workspaceId),
  );
  const leadAgentId = workspace?.agentId ?? null;
  const lanes = useRoomStore((store) => store.members);
  const statuses = useWorkspaceStore((store) => store.statuses);
  const activities = useWorkspaceStore((store) => store.activities);
  const backgrounds = useWorkspaceStore((store) => store.backgrounds);
  const agents = useAgentStore((store) => store.agents);

  const participants = workspace?.participants;
  const mentionables = useMemo(
    () => (coreRooms ? mentionablesOf(agents, participants ?? []) : []),
    [agents, participants, coreRooms],
  );

  // Every session but the lead's is a member's: one that writes in its own workspace (ADR-0661)
  // or, from before it, one that reads.
  const memberKey = (workspace?.sessions ?? [])
    .filter((session) => session.agentId !== leadAgentId)
    .map((session) => `${session.agentId}=${session.sessionId}`)
    .join(",");
  const room = useRef<RoomMembers | null>(null);
  useEffect(() => {
    if (workspaceId === null || sessionId === null || !coreRooms) return;
    const created = new RoomMembers(host, commands, workspaceId, leadAgentId);
    room.current = created;
    return () => {
      created.close();
      if (room.current === created) room.current = null;
    };
  }, [host, commands, workspaceId, sessionId, coreRooms, leadAgentId]);
  useEffect(() => {
    for (const pair of memberKey === "" ? [] : memberKey.split(",")) {
      const [agentId = "", memberSession = ""] = pair.split("=");
      room.current?.follow({ agentId, sessionId: memberSession });
    }
  }, [memberKey, room]);

  // The agents wait at the exchange budget until the owner's next turn (Lervo ADE rooms, "Bounds").
  const leadItems = useConversationStore((store) => store.window.items);
  const pause = useMemo(
    () =>
      coreRooms
        ? roomPause([leadItems, ...Object.values(lanes).map((lane) => lane.window.items)])
        : null,
    [coreRooms, leadItems, lanes],
  );

  const nameOf = (agentId: string | null) =>
    agents.find((agent) => agent.agentId === agentId)?.displayName ?? null;

  // What the lead answered elsewhere, read again whenever its session's status changes.
  const answering = useWorkspaceStore(
    (store) => store.advertisedCommands?.includes("room.answers") === true,
  );
  const leadStatus = useWorkspaceStore((store) =>
    sessionId === null ? undefined : store.statuses[sessionId],
  );
  const leadName = nameOf(leadAgentId);
  const agentNames = useMemo(
    () => new Map(agents.map((agent) => [agent.agentId, agent.displayName])),
    [agents],
  );
  // Another conversation's lines never show here while this one's are read.
  useEffect(() => {
    useRoomStore.setState({ answers: [] });
  }, [workspaceId]);
  useEffect(() => {
    if (workspaceId === null || !answering || leadName === null) {
      useRoomStore.setState({ answers: [] });
      return;
    }
    let current = true;
    void loadRoomAnswers(
      commands,
      workspaceId,
      leadName,
      (agentId) => agentNames.get(agentId) ?? null,
      () => current,
    );
    return () => {
      current = false;
    };
  }, [commands, workspaceId, answering, leadName, agentNames, leadStatus]);
  const named = (name: string, activity: string) =>
    intl.formatMessage({ id: "conversation.working.agent" }, { name, activity });

  return {
    mentionables,
    pause,
    /**
     * The work the conversation's agents left running after their turns: the lead's, then each
     * joined agent's, or null when none runs.
     */
    background: backgroundLineOf([
      ...(sessionId === null
        ? []
        : [
            {
              name: leadName,
              working: visibleStatus(statuses[sessionId]) === "working",
              background: backgrounds[sessionId],
            },
          ]),
      ...Object.values(lanes).map((lane) => ({
        name: nameOf(lane.agentId),
        working: visibleStatus(statuses[lane.sessionId]) === "working",
        background: backgrounds[lane.sessionId],
      })),
    ]),
    /** True when the owner's turn went to agents beyond the lead only. */
    route: (text: string): Promise<boolean> =>
      workspaceId === null || sessionId === null || !coreRooms || leadAgentId === null
        ? Promise.resolve(false)
        : routeTurn({ host, commands, room: room.current, workspaceId, leadAgentId, text }),
    /**
     * The working line: the lead's activity as before, or, while joined agents work too, each
     * working agent and what it does on the one line, so the conversation never moves. An agent
     * the shown team does not name stays off it; the team lists again to name it.
     */
    workingLine: (lead: string | null): string | null =>
      workingLineOf({
        lead: lead === null ? null : { name: leadName, activity: lead },
        members: Object.values(lanes)
          .filter((lane) => onWorkingLine(statuses[lane.sessionId], activities[lane.sessionId]))
          .map((lane) => ({
            name: nameOf(lane.agentId),
            activity: activityText(intl, activityOf(lane.window, activities[lane.sessionId])),
          })),
        named,
        list: (entries, more) => grouped(intl, entries, more),
      }),
  };
}
