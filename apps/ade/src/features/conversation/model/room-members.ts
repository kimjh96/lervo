// The sessions of the agents that joined the open conversation (Lervo ADE rooms, "The ADE").
import type { HostMessage } from "@lervo/session-host-contract";

import { failureCode, type SessionHost } from "../../../ports";
import { useWorkspaceStore } from "../../workspaces/model";
import { sendAttach, type SentAttach } from "./attach";
import { DeltaBuffer } from "./deltas";
import { withFailedRead } from "./failed-read";
import { rowsBegun } from "./live-append";
import { MemberLanes, type RoomMember } from "./member-lanes";
import { showsNothing, stillOpens } from "./opening";
import { PageReader } from "./page-reader";
import type { MemberLane } from "./room";
import { arriveInRoom, useRoomStore } from "./room-store";
import { StartPoints } from "./start-points";
import { useConversationStore } from "./store";
import {
  applyAppended,
  applyAttaching,
  applyPage,
  type ConversationWindow,
  emptyWindow,
} from "./window";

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
 * long as the conversation stayed open (pli_37e01583). Each agent has one lane. An attach lasts as
 * long as its connection, so each new one attaches and reads every lane again.
 */
export class RoomMembers {
  private readonly unsubscribe: (() => void)[] = [];
  private readonly members = new Map<string, RoomMember>();
  private readonly lanes = new MemberLanes();
  /**
   * The sessions whose live items the lanes receive, attached while they ran, and whether a page
   * was read since the attach.
   */
  private readonly attached = new Map<string, "unread" | "read">();
  /**
   * The sessions whose lane showed what it opened with. Until then an item is part of what opens,
   * such as the growing reply an attach repeats, and shows with the page instead of arriving.
   */
  private readonly shown = new Set<string>();
  /** The sessions being attached or read now. */
  private readonly loading = new Set<string>();
  /** The sessions among them whose attach ended meanwhile, so each is attached once more after. */
  private readonly again = new Set<string>();
  /** Where the words of each session that starts while the conversation shows go on from. */
  private readonly starts = new StartPoints();
  private readonly pages: PageReader;
  /** Every lane's streamed text, by room ID (`<session>:<item>`), so one frame updates them once. */
  private readonly deltas: DeltaBuffer;
  private closed = false;

  constructor(
    private readonly client: SessionHost,
    leadAgentId: string | null,
    /**
     * Whether the session host reached now knows `follows`, so a lane receives a member's items
     * without keeping its provider running. An older session host keeps it running while the lane
     * shows.
     */
    private readonly follows: () => boolean,
    /** Whether the session host reached now can name a page's sequence. */
    pagesNameSequence: () => boolean,
    /** Runs `run` in the next frame, where streamed text reaches the lanes, as the lead's does. */
    nextFrame: (run: () => void) => void = (run) => requestAnimationFrame(run),
    /** The time now, on the clock the session host dates its items by. */
    private readonly now: () => number = () => Date.now(),
  ) {
    this.deltas = new DeltaBuffer((deltas, arrived) => {
      for (const [sessionId, itemIds] of this.lanes.grow(deltas, arrived))
        if (this.watches(sessionId)) this.arrive(sessionId, itemIds);
    }, nextFrame);
    this.pages = new PageReader(client, pagesNameSequence, () => this.deltas.release());
    useRoomStore.setState({ leadAgentId, members: {}, opening: new Set() });
    this.unsubscribe.push(
      this.client.onMessage((message) => this.receive(message)),
      this.client.onState((state) => {
        this.attached.clear();
        this.starts.connection(this.now());
        if (state === "connected") for (const member of this.members.values()) this.attach(member);
      }),
      useWorkspaceStore.subscribe(() => this.started()),
      // An open that failed over rows shows them at once, and they stay shown once it recovers.
      useConversationStore.subscribe((conversation) => {
        if (conversation.error !== null && !showsNothing(conversation))
          this.waitOnlyFor(() => false);
      }),
    );
  }

  /**
   * Follows each of `members`, once, from its newest page on. A new session of an agent already
   * followed, such as the one a turn that mentions it joins with, replaces the agent's older lane.
   * A conversation that shows nothing yet shows with their pages. An agent that joins later takes
   * its place in the conversation already shown.
   */
  follow(members: readonly RoomMember[]): void {
    if (this.closed) return;
    const joined = members.filter((member) => !this.members.has(member.sessionId));
    if (joined.length > 0 && showsNothing(useConversationStore.getState()))
      useRoomStore.setState(({ opening }) => ({
        opening: new Set([...opening, ...joined.map((member) => member.sessionId)]),
      }));
    if (joined.length > 0 && !stillOpens())
      this.starts.join(joined.map((member) => member.sessionId));
    for (const member of joined) {
      this.track(member);
      this.attach(member);
    }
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
    this.lanes.close();
    for (const sessionId of this.members.keys())
      void this.client.send({ kind: "session.detach", sessionId }).catch(() => undefined);
    useRoomStore.setState({
      leadAgentId: null,
      members: {},
      arrived: new Set(),
      grownAt: {},
      opening: new Set(),
    });
  }

  /** Makes `member` the agent's one followed session, dropping the lane of any older one. */
  private track(member: RoomMember): void {
    const stale = [...this.members.values()].filter(
      (known) => known.agentId === member.agentId && known.sessionId !== member.sessionId,
    );
    for (const known of stale) {
      this.members.delete(known.sessionId);
      this.attached.delete(known.sessionId);
      this.shown.delete(known.sessionId);
      this.starts.forget(known.sessionId);
      this.waitOnlyFor((sessionId) => sessionId !== known.sessionId);
      void this.client
        .send({ kind: "session.detach", sessionId: known.sessionId })
        .catch(() => undefined);
    }
    this.members.set(member.sessionId, member);
    this.lanes.expect(member.sessionId);
    if (stale.length > 0) this.lanes.drop(stale.map((known) => known.sessionId));
  }

  /** Keeps the opening conversation waiting only for the first reads `still` names. */
  private waitOnlyFor(still: (sessionId: string) => boolean): void {
    const { opening } = useRoomStore.getState();
    const left = [...opening].filter(still);
    if (!this.closed && left.length < opening.size)
      useRoomStore.setState({ opening: new Set(left) });
  }

  /** Updates the member's lane, while the member is still the session its agent is followed by. */
  private lane(member: RoomMember, update: (lane: MemberLane) => MemberLane): void {
    if (this.closed || this.members.get(member.sessionId) !== member) return;
    this.lanes.update(member, update);
  }

  /** Attaches every followed session that runs now and whose items the lane does not receive. */
  private started(): void {
    for (const member of this.members.values()) {
      if (!running(member.sessionId)) this.ended(member.sessionId);
      else if (this.attached.get(member.sessionId) !== "read") void this.load(member);
    }
  }

  /** Takes the session's attach as ended with it: what its lane heard is all it said until now. */
  private ended(sessionId: string): void {
    if (this.attached.get(sessionId) === "read")
      this.starts.rest(sessionId, this.lanes.windowOf(sessionId), this.now());
    this.attached.delete(sessionId);
  }

  /**
   * Attaches the member's session anew and reads it, since it has no attach or the one it had
   * ended. During a read it does so once that read ends: the attach that read made may be the one
   * that ended, and the lane then heard nothing more, with no line that said so (Orin,
   * pli_038b0fa3).
   */
  private attach(member: RoomMember): void {
    this.attached.delete(member.sessionId);
    if (this.loading.has(member.sessionId)) this.again.add(member.sessionId);
    else void this.load(member);
  }

  /** The member to attach once more after a read, when its attach ended during that read. */
  private due(sessionId: string): RoomMember | undefined {
    if (!this.again.delete(sessionId) || this.closed || this.client.connection !== "connected")
      return undefined;
    this.attached.delete(sessionId);
    return this.members.get(sessionId);
  }

  /**
   * Reads the member's session, one read at a time. Without a connection nothing is asked: the next
   * one loads every member.
   */
  private async load(member: RoomMember): Promise<void> {
    const { sessionId } = member;
    if (this.closed || this.loading.has(sessionId) || this.client.connection !== "connected")
      return;
    this.loading.add(sessionId);
    let next: RoomMember | undefined = member;
    while (next !== undefined) {
      await this.read(next);
      next = this.due(sessionId);
    }
    this.loading.delete(sessionId);
    this.shown.add(sessionId);
    this.waitOnlyFor((other) => other !== sessionId);
  }

  /**
   * Shows the member's newest page: live from a session that runs, or what the index kept of one
   * that does not. A failure shows as a room line, never silently, unless the session is attached
   * once more right after, which answers for the same gap. Until the page is read after an attach,
   * a new item is not known to follow the lane's last one, so it shows with the page
   * (`applyAttaching`), also in a lane read but not shown yet. A lane that heard its items since a
   * read that failed is only read again.
   */
  private async read(member: RoomMember): Promise<void> {
    const { sessionId } = member;
    const unbroken = this.attached.has(sessionId);
    const ran = running(sessionId);
    let attach: SentAttach | undefined;
    if (!unbroken && this.lanes.windowOf(sessionId) !== undefined)
      this.lane(member, (lane) => ({ ...lane, window: applyAttaching(lane.window) }));
    try {
      // A running session attaches at once, even before its status report arrives.
      if (!unbroken) {
        attach = await this.sendAttach(member);
        this.attached.set(sessionId, "unread");
      }
      const askedAtMs = this.now();
      const page = await this.pages.read(sessionId, "latest");
      this.lanes.read(sessionId);
      // A stored page comes from the index of a session that does not run.
      if (page.stored === true) this.attached.delete(sessionId);
      else if (this.attached.has(sessionId)) this.attached.set(sessionId, "read");
      const restsAtMs = page.stored === true ? askedAtMs : undefined;
      this.land(member, applyPage(emptyWindow, page, "latest"), restsAtMs);
      // A live page after a refused attach: the session started between the two.
      if (attach?.refused() === true && page.stored !== true) this.again.add(sessionId);
    } catch (failure) {
      this.lanes.read(sessionId);
      const code = failureCode(failure);
      // A session that never ran left no index, so nothing it said is missing.
      if (code === "session_not_found") this.lane(member, (lane) => lane);
      else if (!this.again.has(sessionId))
        this.lane(member, (lane) => ({
          ...lane,
          window: withFailedRead(lane.window, { code, atMs: this.now(), unbroken }),
        }));
    } finally {
      if (attach !== undefined) this.settle(sessionId, attach, ran);
    }
  }

  /**
   * Shows `window`, the member's newest page. What a session that started in the open conversation
   * said since arrives; its history, and what a new connection or a resync brings back, does not.
   * `restsAtMs` is when a session that does not run was asked for it.
   */
  private land(
    member: RoomMember,
    window: ConversationWindow,
    restsAtMs: number | undefined,
  ): void {
    if (this.closed || this.members.get(member.sessionId) !== member) return;
    const { sessionId } = member;
    const before = this.lanes.windowOf(sessionId) ?? emptyWindow;
    const said = this.starts.take(sessionId, before, window);
    this.lanes.update(member, (lane) => ({ ...lane, window }), stillOpens() ? [] : said);
    if (restsAtMs !== undefined) this.starts.rest(sessionId, window, restsAtMs);
  }

  /**
   * Counts an attach the session host refused as none, so the session is attached once it runs. A
   * session reported to run during the read (`ran` says whether it was before) is attached right
   * after it, since that report found the lane still reading.
   */
  private settle(sessionId: string, attach: SentAttach, ran: boolean): void {
    attach.letGo();
    if (!attach.refused()) return;
    this.attached.delete(sessionId);
    if (!ran && running(sessionId)) this.again.add(sessionId);
  }

  /** Asks for the session's live items, which the session host refuses while it runs none. */
  private sendAttach(member: RoomMember): Promise<SentAttach> {
    return sendAttach(this.client, () => ({
      kind: "session.attach",
      sessionId: member.sessionId,
      afterSequence: 0,
      ...(this.follows() ? { follows: true } : {}),
    }));
  }

  private receive(message: HostMessage): void {
    if (!("sessionId" in message)) return;
    const member = this.members.get(message.sessionId);
    if (member === undefined) return;
    if (message.kind === "conversation.delta" || message.kind === "conversation.appended")
      this.pages.hear(message);
    if (message.kind === "session.resync_required") this.attach(member);
    else if (message.kind === "conversation.delta")
      this.deltas.add(`${member.sessionId}:${message.itemId}`, message.append);
    else if (message.kind === "conversation.appended") {
      this.deltas.release();
      const { sessionId } = member;
      const before = this.lanes.windowOf(sessionId) ?? emptyWindow;
      const window = applyAppended(before, message.items);
      this.lane(member, (lane) => ({ ...lane, window }));
      const itemIds = message.items.map((item) => item.itemId);
      if (this.watches(sessionId)) this.arrive(sessionId, rowsBegun(before, window, itemIds));
    }
  }

  /**
   * Whether the person watches the session's lane, so its new rows arrive. What was said before the
   * lane shows opens with it, as its history does, and an item heard while the page is read shows
   * with it, as part of what it brings back.
   */
  private watches(sessionId: string): boolean {
    return (
      this.lanes.shows(sessionId) &&
      this.shown.has(sessionId) &&
      !this.loading.has(sessionId) &&
      !stillOpens()
    );
  }

  /** Marks a joined agent's new rows as arriving. */
  private arrive(sessionId: string, itemIds: readonly string[]): void {
    if (this.closed || itemIds.length === 0) return;
    arriveInRoom(itemIds.map((itemId) => `${sessionId}:${itemId}`));
  }
}
