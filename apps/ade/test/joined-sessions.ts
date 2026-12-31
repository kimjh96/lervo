// Conversations of a lead's session and joined agents' for the tests of what they show: session hosts'
// indexes in memory, and the timeline's own reads over them.
import type { ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { afterEach } from "vitest";

import { withLivePage } from "../src/features/conversation/model/live-page";
import { roomView } from "../src/features/conversation/model/room";
import { RoomMembers } from "../src/features/conversation/model/room-members";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { newestShownAt } from "../src/features/conversation/model/start-points";
import { useConversationStore } from "../src/features/conversation/model/store";
import {
  type TimelineReads,
  timelineReads,
} from "../src/features/conversation/model/timeline-pages";
import {
  applyAppended,
  applyAttaching,
  applyPage,
  applyReaderAtLiveEnd,
  emptyWindow,
  PAGE_ITEMS,
} from "../src/features/conversation/model/window";
import { useWorkspaceStore } from "../src/features/workspaces";
import { RequestFailure, type SessionHost } from "../src/ports";

export const LEAD = "ses_lead";
const LEAD_AGENT = "agt_lead";

type Range = { sessionId: string; direction: "before" | "after"; anchorItemId?: string };

export const message = (
  sessionId: string,
  place: number,
  createdAtMs: number,
): ConversationItem => ({
  kind: "agent_message",
  itemId: `itm_${place}`,
  createdAtMs,
  state: "complete",
  text: `${sessionId} ${place}`,
});

/** What the team sent each other, which shows in no row. */
export const handed = (place: number, createdAtMs: number): ConversationItem => ({
  kind: "peer_message",
  itemId: `itm_${place}`,
  createdAtMs,
  state: "complete",
  text: "Look at this.",
  fromAgentId: LEAD_AGENT,
  fromName: null,
});

/** Session hosts' indexes in memory, answered a page at a time as the session host does. */
export class Host {
  connection: SessionHost["connection"] = "connected";
  readonly asked: string[] = [];
  /** The sessions whose next pages fail, with the code they fail with. */
  readonly failing = new Map<string, string>();
  private posts = 0;
  private readonly listeners = new Set<(message: HostMessage) => void>();
  private readonly states = new Set<(state: SessionHost["connection"]) => void>();

  constructor(readonly index: Record<string, ConversationItem[]>) {}

  /** Says an item in the session, which a subscriber hears unless the connection is `lost`. */
  say(sessionId: string, item: ConversationItem, lost = false): void {
    this.index[sessionId]?.push(item);
    if (lost) return;
    const heard = { kind: "conversation.appended", sessionId, sequence: 1, items: [item] } as const;
    for (const hear of this.listeners) hear(heard);
  }

  /** Tells that the session's messages were dropped on a connection that goes on. */
  dropped(sessionId: string): void {
    const told = { kind: "session.resync_required", sessionId, sequence: 1 } as const;
    for (const hear of this.listeners) hear(told as unknown as HostMessage);
  }

  reconnect(): void {
    for (const connection of ["reconnecting", "connected"] as const) {
      this.connection = connection;
      for (const hear of this.states) hear(connection);
    }
  }

  /** The session host's `conversation.range`: toward the start from its end, or from `anchorItemId`. */
  page({ sessionId, direction, anchorItemId }: Range) {
    const side = anchorItemId === undefined && direction === "before" ? "latest" : direction;
    this.asked.push(`${sessionId} ${side}`);
    const code = this.failing.get(sessionId);
    if (code !== undefined) throw new RequestFailure(code, {});
    const all = this.index[sessionId] ?? [];
    const at = all.findIndex(({ itemId }) => itemId === anchorItemId);
    if (anchorItemId !== undefined && at === -1) throw new RequestFailure("range_invalid", {});
    const until = side === "before" ? at : all.length;
    const start = side === "after" ? at + 1 : Math.max(0, until - PAGE_ITEMS);
    const end = Math.min(until, start + PAGE_ITEMS);
    return {
      kind: "conversation.page" as const,
      requestId: "req_page",
      sessionId,
      items: all.slice(start, end),
      hasEarlier: start > 0,
      hasLater: end < all.length,
    };
  }

  async post(): Promise<string> {
    return `req_${(this.posts += 1)}`;
  }

  async request(build: () => Range) {
    return this.page(build());
  }

  async send(): Promise<void> {}

  onMessage(hear: (message: HostMessage) => void) {
    this.listeners.add(hear);
    return () => this.listeners.delete(hear);
  }

  onState(hear: (state: SessionHost["connection"]) => void) {
    this.states.add(hear);
    return () => this.states.delete(hear);
  }
}

/** The lead's own reads, as `history-reads.ts` lands them. */
function leadReads(host: Host): TimelineReads {
  const land = (side: "before" | "after") => {
    const { window } = useConversationStore.getState();
    const anchor = (side === "before" ? window.items[0] : window.items.at(-1))?.itemId;
    if (anchor === undefined) return;
    const page = host.page({ sessionId: LEAD, direction: side, anchorItemId: anchor });
    useConversationStore.setState({ window: applyPage(window, page, side, anchor) });
  };
  return {
    loadEarlier: async () => land("before"),
    retryEarlier: async () => land("before"),
    loadLater: async () => land("after"),
    readerAtLiveEnd: (live) =>
      useConversationStore.setState(({ window }) => ({
        window: applyReaderAtLiveEnd(window, live),
      })),
    showLatest: async () => {
      if (useConversationStore.getState().window.hasLater) {
        const page = host.page({ sessionId: LEAD, direction: "before" });
        useConversationStore.setState({ window: applyPage(emptyWindow, page, "latest") });
      }
      return true;
    },
  };
}

export const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let room: RoomMembers | null = null;

/** Opens the conversation of `index`, its lead's session first, and returns how it is read. */
export async function open(index: Record<string, ConversationItem[]>) {
  const host = new Host(index);
  const joined = Object.keys(index).filter((sessionId) => sessionId !== LEAD);
  const page = host.page({ sessionId: LEAD, direction: "before" });
  useConversationStore.setState({ window: applyPage(emptyWindow, page, "latest") });
  room = new RoomMembers(
    host as unknown as SessionHost,
    LEAD_AGENT,
    () => true,
    () => false,
    (run) => run(),
  );
  await follow(joined);
  const reads = timelineReads(leadReads(host));
  reads.readWith(() => room);
  return { host, reads };
}

/** Follows the sessions, as when another agent joins the open conversation. */
export async function follow(sessionIds: readonly string[]): Promise<void> {
  const statuses = Object.fromEntries(sessionIds.map((sessionId) => [sessionId, "idle" as const]));
  useWorkspaceStore.setState({ statuses });
  room?.follow(sessionIds.map((sessionId) => ({ sessionId, agentId: `agt_${sessionId}` })));
  await settle();
}

/** The lead says an item, which its window hears. */
export function leadSays(host: Host, item: ConversationItem): void {
  host.say(LEAD, item);
  useConversationStore.setState(({ window }) => ({ window: applyAppended(window, [item]) }));
}

/** Loses the connection and brings it back: every session attaches again and reads its newest page. */
export async function reattach(host: Host): Promise<void> {
  useConversationStore.setState(({ window }) => ({
    window: applyAttaching(window, newestShownAt()),
  }));
  host.reconnect();
  const page = host.page({ sessionId: LEAD, direction: "before" });
  useConversationStore.setState(({ window }) => ({
    window: withLivePage(window, page, "live", true).window,
  }));
  await settle();
}

/** Closes the conversation `open` opened. */
export function close(): void {
  room?.close();
  room = null;
  useWorkspaceStore.setState({ statuses: {} });
  useRoomStore.setState(useRoomStore.getInitialState());
  useConversationStore.setState(useConversationStore.getInitialState());
}

export const view = () =>
  roomView(
    useConversationStore.getState().window,
    LEAD_AGENT,
    Object.values(useRoomStore.getState().members),
  );
export const texts = () => view().window.items.map((item) => ("text" in item ? item.text : ""));

/** Every message of `index` in the order it was said, without what shows in no row. */
export const allSaid = (index: Record<string, ConversationItem[]>) =>
  Object.values(index)
    .flat()
    .filter(({ kind }) => kind !== "peer_message")
    .toSorted((a, b) => a.createdAtMs - b.createdAtMs)
    .map((item) => ("text" in item ? item.text : ""));

export const several = (sessionId: string, count: number, at: (place: number) => number) =>
  Array.from({ length: count }, (_, place) => message(sessionId, place, at(place)));

afterEach(close);
