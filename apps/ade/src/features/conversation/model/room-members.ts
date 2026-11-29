// The sessions of the agents that joined the open conversation (Lervo ADE rooms, "The ADE").
import type { HostMessage } from "@lervo/session-host-contract";

import {
  type ApplicationCommands,
  failureCode,
  RequestFailure,
  type SessionHost,
} from "../../../ports";
import { useAgentStore } from "../../agents/model";
import { useWorkspaceStore } from "../../workspaces/model";
import type { MemberLane } from "./room";
import { forgetArrivals, withoutArrivals } from "./arrivals";
import { useRoomStore } from "./room-store";
import { applyAppended, applyDelta, applyPage, emptyWindow, PAGE_ITEMS } from "./window";

/** One agent's session in the conversation. */
export interface RoomMember {
  readonly agentId: string;
  readonly sessionId: string;
}

/** How long a member's session may take to start once the core reopened it. */
const START_WAIT_MS = 6_000;

/** Whether the session host reports the session running: known, and not ended. */
function running(sessionId: string): boolean {
  const status = useWorkspaceStore.getState().statuses[sessionId];
  return status !== undefined && status !== "ended";
}

/**
 * Follows each joined agent's own session: its newest page, then its live items. A member whose
 * session does not run, such as after the session host restarted, reopens through `room.join`,
 * which resumes the agent's session beside the lead, or starts it again as a new session; either
 * way, the agent's lane follows the session the core answers with. Each agent has one lane.
 */
export class RoomMembers {
  private readonly unsubscribe: (() => void)[] = [];
  private readonly members = new Map<string, RoomMember>();
  private closed = false;

  constructor(
    private readonly client: SessionHost,
    private readonly commands: ApplicationCommands,
    private readonly workspaceId: string,
    leadAgentId: string | null,
    /** Waits; injected, so tests and an idle window never depend on real timers. */
    private readonly schedule: (run: () => void, ms: number) => () => void = (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  ) {
    useRoomStore.setState({ leadAgentId, members: {}, unrouted: null });
    this.unsubscribe.push(this.client.onMessage((message) => this.receive(message)));
  }

  /**
   * Follows `member`, once, from its newest page on. A new session of an agent already followed,
   * such as the one a turn that mentions it joins with, replaces the agent's older lane.
   */
  follow(member: RoomMember): void {
    if (this.closed || this.members.has(member.sessionId)) return;
    this.track(member);
    void this.load(member);
  }

  /** The joined agent's running session, when it has one. */
  sessionOf(agentId: string): string | undefined {
    for (const member of this.members.values())
      if (member.agentId === agentId) return member.sessionId;
    return undefined;
  }

  close(): void {
    this.closed = true;
    for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
    for (const sessionId of this.members.keys())
      void this.client.send({ kind: "session.detach", sessionId }).catch(() => undefined);
    useRoomStore.setState({ leadAgentId: null, members: {}, unrouted: null, arrived: new Set() });
  }

  /** Makes `member` the agent's one followed session, dropping the lane of any older one. */
  private track(member: RoomMember): void {
    const stale = [...this.members.values()].filter(
      (known) => known.agentId === member.agentId && known.sessionId !== member.sessionId,
    );
    for (const known of stale) {
      this.members.delete(known.sessionId);
      void this.client
        .send({ kind: "session.detach", sessionId: known.sessionId })
        .catch(() => undefined);
    }
    this.members.set(member.sessionId, member);
    if (stale.length === 0 || this.closed) return;
    const lanes = { ...useRoomStore.getState().members };
    for (const known of stale) delete lanes[known.sessionId];
    useRoomStore.setState({ members: lanes });
  }

  /** Updates the member's lane, while the member is still the session its agent is followed by. */
  private lane(member: RoomMember, update: (lane: MemberLane) => MemberLane): void {
    if (this.closed || this.members.get(member.sessionId) !== member) return;
    const members = useRoomStore.getState().members;
    const lane = members[member.sessionId] ?? { ...member, window: emptyWindow };
    useRoomStore.setState({ members: { ...members, [member.sessionId]: update(lane) } });
  }

  /**
   * Attaches to the member's session. A session that does not run, such as after the session
   * host restarted or stopped it while idle, is reopened by the core through `room.join`, which
   * resumes it or answers with the agent's new session; the lane follows the answered session,
   * and the host's status report says when it runs. The join carries no turn, so the core only
   * resumes: an agent with nothing to resume here answers `room_resume_unavailable`. A failure
   * shows as a room line, never silently.
   */
  private async load(member: RoomMember): Promise<void> {
    let current = member;
    try {
      // A running session attaches at once, even before its status report arrives.
      if (await this.attached(member)) return;
      const joined = await this.commands.run("room.join", {
        workspaceId: this.workspaceId,
        agentId: member.agentId,
      });
      if (joined.sessionId !== member.sessionId) {
        current = { agentId: member.agentId, sessionId: joined.sessionId };
        this.track(current);
      }
      await this.started(current.sessionId);
      await this.attach(current);
    } catch (failure) {
      this.failed(current, failureCode(failure));
    }
  }

  /** Attaches when the session runs; false when the session host has none. */
  private async attached(member: RoomMember): Promise<boolean> {
    try {
      await this.attach(member);
      return true;
    } catch (failure) {
      if (failure instanceof RequestFailure && failure.code === "session_not_found") return false;
      throw failure;
    }
  }

  /** Resolves once the session host reports the session running; rejects after the wait. */
  private started(sessionId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (running(sessionId)) return resolve();
      const stop = useWorkspaceStore.subscribe(() => {
        if (!running(sessionId)) return;
        stop();
        cancel();
        resolve();
      });
      const cancel = this.schedule(() => {
        stop();
        reject(new RequestFailure("session_not_found"));
      }, START_WAIT_MS);
    });
  }

  /**
   * Shows in the member's lane that its session could not reopen: with the failure's code, or, for
   * an agent with nothing to resume here, that a turn mentioning it starts it again.
   */
  private failed(member: RoomMember, code: string): void {
    const agent =
      useAgentStore.getState().agents.find((known) => known.agentId === member.agentId)
        ?.displayName ?? member.agentId;
    const notice =
      code === "room_resume_unavailable"
        ? { code: "room_resume_unavailable", parameters: { agent } }
        : { code: "room_rejoin_failed", parameters: { code } };
    this.lane(member, (lane) => ({
      ...lane,
      window: applyAppended(lane.window, [
        {
          kind: "lervo_notice",
          itemId: "rejoin-failed",
          createdAtMs: Date.now(),
          state: "complete",
          ...notice,
        },
      ]),
    }));
  }

  private async attach(member: RoomMember): Promise<void> {
    await this.client.post({
      kind: "session.attach",
      sessionId: member.sessionId,
      afterSequence: 0,
    });
    const page = await this.client.request({
      kind: "conversation.range",
      sessionId: member.sessionId,
      direction: "before",
      limit: PAGE_ITEMS,
    });
    if (page.kind !== "conversation.page") throw new RequestFailure("range_invalid");
    // A stored page comes from the index of a session that does not run: the member rejoins.
    if (page.stored === true) throw new RequestFailure("session_not_found");
    this.lane(member, (lane) => ({ ...lane, window: applyPage(emptyWindow, page, "latest") }));
  }

  private receive(message: HostMessage): void {
    if (!("sessionId" in message)) return;
    const member = this.members.get(message.sessionId);
    if (member === undefined) return;
    if (message.kind === "session.resync_required") void this.load(member);
    else if (message.kind === "conversation.delta")
      this.lane(member, (lane) => ({
        ...lane,
        window: applyDelta(lane.window, message.itemId, message.append),
      }));
    else if (message.kind === "conversation.appended") {
      const known = new Set(
        useRoomStore.getState().members[member.sessionId]?.window.items.map((item) => item.itemId),
      );
      this.lane(member, (lane) => ({ ...lane, window: applyAppended(lane.window, message.items) }));
      this.arrive(
        message.items
          .filter((item) => !known.has(item.itemId))
          .map((item) => `${member.sessionId}:${item.itemId}`),
      );
    }
  }

  /** Marks a joined agent's new items as arriving, as the lead's are, until they have entered. */
  private arrive(ids: readonly string[]): void {
    if (this.closed || ids.length === 0) return;
    useRoomStore.setState((state) => ({ arrived: new Set([...state.arrived, ...ids]) }));
    forgetArrivals(ids, (done) =>
      useRoomStore.setState((state) => ({ arrived: withoutArrivals(state.arrived, done) })),
    );
  }
}
