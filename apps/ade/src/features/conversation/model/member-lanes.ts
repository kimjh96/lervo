// The joined agents' lanes, and when the open conversation shows them.
import { rowsBegun } from "./live-append";
import type { MemberLane } from "./room";
import { arriveInRoom, useRoomStore } from "./room-store";
import { applyDelta, emptyWindow } from "./window";

/** One agent's session in the conversation. */
export interface RoomMember {
  readonly agentId: string;
  readonly sessionId: string;
}

/** How long lanes that were read wait for the ones still being read: the time a switch may take. */
const TOGETHER_WITHIN_MS = 300;

/**
 * Holds each joined agent's lane, and shows the lanes that a conversation opens with together. Every
 * update of the shown lanes builds the conversation's whole timeline again, and one update for each
 * of ten agents made 92 to 159 MB of script memory at every opening (pli_6e4f7888). A slow agent
 * holds the others back for a bounded time, and a lane that shows lines never waits. A lane whose
 * first page is still being read keeps what it heard to itself until the read ends.
 */
export class MemberLanes {
  private lanes: Readonly<Record<string, MemberLane>> = {};
  /** The sessions whose lanes have no line yet and are being read. */
  private readonly unread = new Set<string>();
  /** The rows, by session and room ID, that arrive once their lanes show. */
  private arriving: ReadonlyMap<string, readonly string[]> = new Map();
  private wait: ReturnType<typeof setTimeout> | undefined;

  /** The lane's window now, shown or not yet. */
  windowOf(sessionId: string): MemberLane["window"] | undefined {
    return this.lanes[sessionId]?.window;
  }

  /** Whether the conversation shows the lane as it is now. */
  shows(sessionId: string): boolean {
    return !this.unread.has(sessionId) && useRoomStore.getState().members[sessionId] !== undefined;
  }

  /**
   * Expects the page of a session's lane that has no line yet. The lanes read before it wait for it,
   * and what it hears meanwhile shows once the read ends (`read`), with the page or without one.
   */
  expect(sessionId: string): void {
    this.unread.add(sessionId);
  }

  /** Takes the session's first page as read, or as one that could not be. */
  read(sessionId: string): void {
    this.unread.delete(sessionId);
  }

  /** Changes the member's lane. The items of `arriving` arrive as it shows, however long it waits. */
  update(
    member: RoomMember,
    change: (lane: MemberLane) => MemberLane,
    arriving: readonly string[] = [],
  ): void {
    const { sessionId } = member;
    const lane = this.lanes[sessionId] ?? { ...member, window: emptyWindow };
    this.lanes = { ...this.lanes, [sessionId]: change(lane) };
    this.hold(sessionId, arriving);
    if (this.shows(sessionId)) this.show();
    else this.showTogether();
  }

  /** The sessions with a lane. */
  sessions(): readonly string[] {
    return Object.keys(this.lanes);
  }

  /** Changes the window of a lane the conversation still has. */
  change(sessionId: string, change: (window: MemberLane["window"]) => MemberLane["window"]): void {
    const lane = this.lanes[sessionId];
    if (lane !== undefined) this.update(lane, (held) => ({ ...held, window: change(held.window) }));
  }

  /** Changes every lane's window, in one update at most. */
  changeEach(change: (window: MemberLane["window"]) => MemberLane["window"]): void {
    const lanes = Object.values(this.lanes).map((lane) => {
      const window = change(lane.window);
      return window === lane.window ? lane : { ...lane, window };
    });
    if (lanes.every((lane) => this.lanes[lane.sessionId] === lane)) return;
    this.lanes = Object.fromEntries(lanes.map((lane) => [lane.sessionId, lane]));
    if (lanes.some(({ sessionId }) => this.shows(sessionId))) this.show();
  }

  /** Marks rows the lane holds as arriving: now when it shows, or else as it does. */
  arrive(sessionId: string, itemIds: readonly string[]): void {
    if (itemIds.length === 0) return;
    this.hold(sessionId, itemIds);
    if (this.shows(sessionId)) this.letArrive();
  }

  /**
   * Adds a frame's streamed text to the lanes it belongs to, in one update, and returns the items it
   * gave their rows, by session.
   */
  grow(
    deltas: ReadonlyMap<string, string>,
    arrived: ReadonlyMap<string, number>,
  ): ReadonlyMap<string, readonly string[]> {
    const lanes = { ...this.lanes };
    const begun = new Map<string, string[]>();
    let shown = false;
    for (const [roomItemId, text] of deltas) {
      const split = roomItemId.indexOf(":");
      const sessionId = roomItemId.slice(0, split);
      const lane = lanes[sessionId];
      if (lane === undefined) continue;
      const itemId = roomItemId.slice(split + 1);
      const window = applyDelta(lane.window, itemId, text);
      lanes[sessionId] = { ...lane, window };
      const rows = rowsBegun(lane.window, window, [itemId]);
      if (rows.length > 0) begun.set(sessionId, [...(begun.get(sessionId) ?? []), ...rows]);
      shown ||= this.shows(sessionId);
    }
    this.lanes = lanes;
    if (shown) this.show({ grownAt: Object.fromEntries(arrived) });
    return begun;
  }

  /** Drops the lanes of sessions the conversation no longer follows. */
  drop(sessionIds: readonly string[]): void {
    const lanes = { ...this.lanes };
    for (const sessionId of sessionIds) {
      delete lanes[sessionId];
      this.unread.delete(sessionId);
    }
    this.lanes = lanes;
    this.show();
  }

  close(): void {
    clearTimeout(this.wait);
    this.wait = undefined;
    this.unread.clear();
    this.arriving = new Map();
    this.lanes = {};
  }

  /** Shows the lanes once none is being read, or once they have waited long enough. */
  private showTogether(): void {
    if (this.unread.size === 0) this.show();
    else this.wait ??= setTimeout(() => this.show(), TOGETHER_WITHIN_MS);
  }

  private show(grown: { readonly grownAt?: Readonly<Record<string, number>> } = {}): void {
    clearTimeout(this.wait);
    this.wait = undefined;
    this.letArrive();
    useRoomStore.setState({ members: this.readLanes(), ...grown });
  }

  /** The lanes as the conversation shows them: one still being read stays as it was. */
  private readLanes(): Readonly<Record<string, MemberLane>> {
    if (this.unread.size === 0) return this.lanes;
    const { members } = useRoomStore.getState();
    const lanes = { ...this.lanes };
    for (const sessionId of this.unread) {
      const shown = members[sessionId];
      if (shown === undefined) delete lanes[sessionId];
      else if (sessionId in lanes) lanes[sessionId] = shown;
    }
    return lanes;
  }

  private hold(sessionId: string, itemIds: readonly string[]): void {
    if (itemIds.length === 0) return;
    const held = this.arriving.get(sessionId) ?? [];
    const rows = itemIds.map((itemId) => `${sessionId}:${itemId}`);
    this.arriving = new Map(this.arriving).set(sessionId, [...held, ...rows]);
  }

  private letArrive(): void {
    const all = [...this.arriving];
    const arriving = all.filter(([sessionId]) => !this.unread.has(sessionId));
    this.arriving = new Map(all.filter(([sessionId]) => this.unread.has(sessionId)));
    if (arriving.length > 0) arriveInRoom(arriving.flatMap(([, rows]) => rows));
  }
}
