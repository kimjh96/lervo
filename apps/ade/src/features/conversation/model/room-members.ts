// The sessions of the agents that joined the open conversation (Lervo ADE rooms, "The ADE").
import type { HostMessage } from "@lervo/session-host-contract";

import { failureCode, RequestFailure, type SessionHost } from "../../../ports";
import { forgetArrivals, useWorkspaceStore, withoutArrivals } from "../../workspaces/model";
import { DeltaBuffer } from "./deltas";
import { PageReader } from "./page-reader";
import type { MemberLane } from "./room";
import { useRoomStore } from "./room-store";
import { applyAppended, applyDelta, applyPage, emptyWindow } from "./window";

/** One agent's session in the conversation. */
export interface RoomMember {
  readonly agentId: string;
  readonly sessionId: string;
}

/** Whether the session host reports the session running: known, and not ended. */
function running(sessionId: string): boolean {
  const status = useWorkspaceStore.getState().statuses[sessionId];
  return status !== undefined && status !== "ended";
}

/**
 * Follows each joined agent's own session: its newest page, then its live items while it runs. A
 * member whose session does not run, such as one the session host stopped while it rested, shows
 * the conversation its index kept, and its lane attaches again once a turn that mentions the agent
 * starts the session. Opening the conversation starts no agent: until 2026-12-04 it resumed every
 * member through `room.join`, and the lanes it attached kept each one's provider running for as
 * long as the conversation stayed open (pli_37e01583). Each agent has one lane.
 */
export class RoomMembers {
  private readonly unsubscribe: (() => void)[] = [];
  private readonly members = new Map<string, RoomMember>();
  /** The sessions whose live items the lanes receive, attached while they ran. */
  private readonly live = new Set<string>();
  /** The sessions being attached or read now. */
  private readonly loading = new Set<string>();
  private readonly pages: PageReader;
  /** Every lane's streamed text, by room ID (`<session>:<item>`), so one frame updates them once. */
  private readonly deltas: DeltaBuffer;
  private closed = false;

  constructor(
    private readonly client: SessionHost,
    leadAgentId: string | null,
    /**
     * Whether the session host knows `follows`, so a lane receives a member's items without
     * keeping its provider running. An older session host keeps it running while the lane shows.
     */
    private readonly follows: boolean,
    /** Whether the session host reached now can name a page's sequence. */
    pagesNameSequence: () => boolean,
    /** Runs `run` in the next frame, where streamed text reaches the lanes, as the lead's does. */
    nextFrame: (run: () => void) => void = (run) => requestAnimationFrame(run),
  ) {
    this.deltas = new DeltaBuffer((deltas, arrived) => this.grow(deltas, arrived), nextFrame);
    this.pages = new PageReader(client, pagesNameSequence, () => this.deltas.release());
    useRoomStore.setState({ leadAgentId, members: {}, unrouted: null });
    this.unsubscribe.push(
      this.client.onMessage((message) => this.receive(message)),
      useWorkspaceStore.subscribe(() => this.started()),
    );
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
    useRoomStore.setState({
      leadAgentId: null,
      members: {},
      unrouted: null,
      arrived: new Set(),
      grownAt: {},
    });
  }

  /** Makes `member` the agent's one followed session, dropping the lane of any older one. */
  private track(member: RoomMember): void {
    const stale = [...this.members.values()].filter(
      (known) => known.agentId === member.agentId && known.sessionId !== member.sessionId,
    );
    for (const known of stale) {
      this.members.delete(known.sessionId);
      this.live.delete(known.sessionId);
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

  /** Attaches every followed session that runs now and whose items the lane does not receive. */
  private started(): void {
    for (const member of this.members.values()) {
      if (!running(member.sessionId)) this.live.delete(member.sessionId);
      else if (!this.live.has(member.sessionId)) void this.load(member);
    }
  }

  /**
   * Shows the member's newest page: live from a session that runs, or what the index kept of one
   * that does not. A failure shows as a room line, never silently.
   */
  private async load(member: RoomMember): Promise<void> {
    const { sessionId } = member;
    if (this.closed || this.loading.has(sessionId)) return;
    this.loading.add(sessionId);
    try {
      // A running session attaches at once, even before its status report arrives.
      const attached = await this.attach(member);
      const page = await this.pages.read(sessionId, "latest");
      // A stored page comes from the index of a session that does not run.
      if (attached && page.stored !== true) this.live.add(sessionId);
      this.lane(member, (lane) => ({ ...lane, window: applyPage(emptyWindow, page, "latest") }));
    } catch (failure) {
      const code = failureCode(failure);
      // A session that never ran left no index, so nothing it said is missing.
      if (code === "session_not_found") this.lane(member, (lane) => lane);
      else this.failed(member, code);
    } finally {
      this.loading.delete(sessionId);
    }
  }

  /** Attaches to the member's session; false when the session host has none running. */
  private async attach(member: RoomMember): Promise<boolean> {
    try {
      await this.client.post({
        kind: "session.attach",
        sessionId: member.sessionId,
        afterSequence: 0,
        ...(this.follows ? { follows: true } : {}),
      });
      return true;
    } catch (failure) {
      if (failure instanceof RequestFailure && failure.code === "session_not_found") return false;
      throw failure;
    }
  }

  /** Shows in the member's lane that its conversation could not be read, with the failure's code. */
  private failed(member: RoomMember, code: string): void {
    this.lane(member, (lane) => ({
      ...lane,
      window: applyAppended(lane.window, [
        {
          kind: "lervo_notice",
          itemId: "rejoin-failed",
          createdAtMs: Date.now(),
          state: "complete",
          code: "room_rejoin_failed",
          parameters: { code },
        },
      ]),
    }));
  }

  private receive(message: HostMessage): void {
    if (!("sessionId" in message)) return;
    const member = this.members.get(message.sessionId);
    if (member === undefined) return;
    if (message.kind === "conversation.delta" || message.kind === "conversation.appended")
      this.pages.hear(message);
    if (message.kind === "session.resync_required") void this.load(member);
    else if (message.kind === "conversation.delta")
      this.deltas.add(`${member.sessionId}:${message.itemId}`, message.append);
    else if (message.kind === "conversation.appended") {
      this.deltas.release();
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

  /** Adds a frame's streamed text to the lanes it belongs to, in one update of the store. */
  private grow(deltas: ReadonlyMap<string, string>, arrived: ReadonlyMap<string, number>): void {
    if (this.closed) return;
    const members = { ...useRoomStore.getState().members };
    for (const [roomItemId, text] of deltas) {
      const split = roomItemId.indexOf(":");
      const sessionId = roomItemId.slice(0, split);
      const lane = members[sessionId];
      if (lane === undefined || !this.members.has(sessionId)) continue;
      members[sessionId] = {
        ...lane,
        window: applyDelta(lane.window, roomItemId.slice(split + 1), text),
      };
    }
    useRoomStore.setState({ members, grownAt: Object.fromEntries(arrived) });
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
