// The conversation's agents beyond its lead, as the conversation view uses them (Lervo ADE rooms).
import { useLayoutEffect, useMemo, useRef } from "react";

import type { SentImage } from "@lervo/session-host-contract";

import type { ApplicationCommands } from "../../../../ports";
import { managesAgents, useAgentStore } from "../../../agents";
import { useAskHostKnows } from "../../../connection";
import { useWorkspaceStore } from "../../../workspaces";
import type { HeldHost } from "../../model/held-host";
import { mentionablesOf } from "../../model/mentionables";
import type { HandingOver } from "../../model/reply-sending";
import { RoomMembers } from "../../model/room-members";
import { leadOr } from "../../model/room-mention-check";
import { roomPause } from "../../model/room-pause";
import { routeTurn } from "../../model/room-routing";
import { useRoomStore } from "../../model/room-store";
import type { ConversationSource } from "../../model/source";
import { openWithNames } from "../../model/speaker-names";
import { useConversationStore } from "../../model/store";
import { timelineReads } from "../../model/timeline-pages";
import { useMemberRows } from "../window-rows";

/**
 * A conversation's room: it follows each joined agent's session, refreshes the list when an agent
 * joins, offers the agents the reply card's `@` mentions, routes the owner's mentions, and names
 * each working agent on the working line, and says when the agents wait at the exchange budget.
 * Without a core that holds rooms, it does nothing.
 */
export function useRoom(input: {
  /** The lead's session, whose history the timeline reads with the joined agents'. */
  source: ConversationSource;
  host: HeldHost;
  commands: ApplicationCommands;
  workspaceId: string | null;
  sessionId: string | null;
}) {
  const { source, host, commands, workspaceId, sessionId } = input;
  const coreRooms = useWorkspaceStore(
    (store) => store.advertisedCommands?.includes("room.route") === true,
  );
  // Until the core says what it knows, as at launch, the joined agents the list names are read, so
  // the conversation opens with their rows instead of taking them in between its own.
  const followsMembers = useWorkspaceStore(
    ({ advertisedCommands: known }) => known === null || known.includes("room.route"),
  );
  const workspace = useWorkspaceStore((store) =>
    store.workspaces.find((candidate) => candidate.workspaceId === workspaceId),
  );
  const leadAgentId = workspace?.agentId ?? null;
  const lanes = useMemberRows();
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
  const reads = useMemo(() => timelineReads(source), [source]);
  useLayoutEffect(() => reads.readWith(() => room.current), [reads]);
  const follows = useAskHostKnows("follows");
  const pagesNameSequence = useAskHostKnows("pageSequence");
  const joinTakesImages = useAskHostKnows("joinImages");
  // Both run before paint: the conversation knows whose pages it opens with before it first shows.
  useLayoutEffect(() => {
    if (workspaceId === null || sessionId === null || !followsMembers) return;
    const created = new RoomMembers(host, leadAgentId, follows, pagesNameSequence, host.nextFrame);
    room.current = created;
    return () => {
      created.close();
      if (room.current === created) room.current = null;
    };
  }, [host, workspaceId, sessionId, followsMembers, leadAgentId, follows, pagesNameSequence]);
  // A room created again follows the same agents again, so this names what creates one too.
  useLayoutEffect(() => {
    const members = memberKey === "" ? [] : memberKey.split(",");
    room.current?.follow(
      members.map((pair) => {
        const [agentId = "", memberSession = ""] = pair.split("=");
        return { agentId, sessionId: memberSession };
      }),
    );
  }, [
    memberKey,
    host,
    workspaceId,
    sessionId,
    followsMembers,
    leadAgentId,
    follows,
    pagesNameSequence,
  ]);

  // Only a core that manages agents is asked for the list, so no other one is waited for.
  const names = useWorkspaceStore((store) => managesAgents(store.advertisedCommands));
  const projectId = workspace?.projectId;
  useLayoutEffect(() => {
    if (!names || projectId === undefined || sessionId === null) return;
    return openWithNames(projectId);
  }, [names, projectId, sessionId]);

  // The agents stand stopped in a loop until it resumes or the owner's next turn (Lervo ADE rooms,
  // "Bounds").
  const leadItems = useConversationStore((store) => store.window.items);
  const pause = useMemo(
    () => (coreRooms ? roomPause([leadItems, ...lanes.map((lane) => lane.window.items)]) : null),
    [coreRooms, leadItems, lanes],
  );

  const unrouted = useRoomStore((store) =>
    workspaceId === null ? null : (store.unrouted[workspaceId] ?? null),
  );

  return {
    reads,
    mentionables,
    pause,
    /** The core's code when the conversation's last turn could not be routed, else null. */
    unrouted,
    /** The agents the owner's turn went to instead of the lead, or null when the lead takes it. */
    route: (
      text: string,
      images: readonly SentImage[],
      handing: HandingOver,
    ): Promise<readonly string[] | null> =>
      workspaceId === null || sessionId === null || !coreRooms || workspace === undefined
        ? Promise.resolve(null)
        : routeTurn({
            host,
            commands,
            room: room.current,
            workspaceId,
            leadAgentId: leadOr(leadAgentId),
            text,
            images,
            joinTakesImages: joinTakesImages(),
            handing,
          }),
  };
}
