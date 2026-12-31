// A conversation with joined agents is read back to its first message: each session has pages of its
// own, and what is not read yet is never left out in silence (pli_91375aeb, pli_5664835e).
import type { ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it } from "vitest";

import { roomView } from "../src/features/conversation/model/room";
import { RoomMembers } from "../src/features/conversation/model/room-members";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useConversationStore } from "../src/features/conversation/model/store";
import {
  type TimelineReads,
  timelineReads,
} from "../src/features/conversation/model/timeline-pages";
import {
  applyAppended,
  applyPage,
  applyReaderAtLiveEnd,
  emptyWindow,
  MAX_WINDOW_ITEMS,
  PAGE_ITEMS,
} from "../src/features/conversation/model/window";
import { useWorkspaceStore } from "../src/features/workspaces";
import { RequestFailure, type SessionHost } from "../src/ports";

const LEAD = "ses_lead";
const LEAD_AGENT = "agt_lead";

type Range = { sessionId: string; direction: "before" | "after"; anchorItemId?: string };

const message = (sessionId: string, place: number, createdAtMs: number): ConversationItem => ({
  kind: "agent_message",
  itemId: `itm_${place}`,
  createdAtMs,
  state: "complete",
  text: `${sessionId} ${place}`,
});

/** What the team sent each other, which shows in no row. */
const handed = (place: number, createdAtMs: number): ConversationItem => ({
  kind: "peer_message",
  itemId: `itm_${place}`,
  createdAtMs,
  state: "complete",
  text: "Look at this.",
  fromAgentId: LEAD_AGENT,
  fromName: null,
});

/** Session hosts' indexes in memory, answered a page at a time as the session host does. */
class Host {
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
    showLatest: async () => true,
  };
}

const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let room: RoomMembers | null = null;

/** Opens the conversation of `index`, its lead's session first, and returns how it is read. */
async function open(index: Record<string, ConversationItem[]>) {
  const host = new Host(index);
  const joined = Object.keys(index).filter((sessionId) => sessionId !== LEAD);
  const page = host.page({ sessionId: LEAD, direction: "before" });
  useConversationStore.setState({ window: applyPage(emptyWindow, page, "latest") });
  const statuses = Object.fromEntries(joined.map((sessionId) => [sessionId, "idle" as const]));
  useWorkspaceStore.setState({ statuses });
  room = new RoomMembers(
    host as unknown as SessionHost,
    LEAD_AGENT,
    () => true,
    () => false,
    (run) => run(),
  );
  room.follow(joined.map((sessionId) => ({ sessionId, agentId: `agt_${sessionId}` })));
  await settle();
  const reads = timelineReads(leadReads(host));
  reads.readWith(() => room);
  return { host, reads };
}

const view = () =>
  roomView(
    useConversationStore.getState().window,
    LEAD_AGENT,
    Object.values(useRoomStore.getState().members),
  );
const texts = () => view().window.items.map((item) => ("text" in item ? item.text : ""));

/** Every message of `index` in the order it was said, without what shows in no row. */
const allSaid = (index: Record<string, ConversationItem[]>) =>
  Object.values(index)
    .flat()
    .filter(({ kind }) => kind !== "peer_message")
    .toSorted((a, b) => a.createdAtMs - b.createdAtMs)
    .map((item) => ("text" in item ? item.text : ""));

const several = (sessionId: string, count: number, at: (place: number) => number) =>
  Array.from({ length: count }, (_, place) => message(sessionId, place, at(place)));

afterEach(() => {
  room?.close();
  room = null;
  useWorkspaceStore.setState({ statuses: {} });
  useRoomStore.setState(useRoomStore.getInitialState());
  useConversationStore.setState(useConversationStore.getInitialState());
});

describe("the history of a conversation with joined agents", () => {
  it("shows no time that a joined agent's session is not read for, and says more exists before", async () => {
    // The lead said 40 lines in the time the joined agent said 250.
    const index = {
      [LEAD]: several(LEAD, 40, (place) => place * 60),
      ses_mina: several("ses_mina", 250, (place) => place * 10 + 1),
    };
    await open(index);
    expect(useConversationStore.getState().window.hasEarlier).toBe(false);
    expect(view().window.hasEarlier).toBe(true);
    expect(texts()).toEqual(allSaid(index).slice(-texts().length));
    expect(texts()[0]).toBe("ses_mina 150");
  });

  it("reads each session back to its first message as the reader goes up, and only the one that is behind", async () => {
    const index = {
      [LEAD]: several(LEAD, 40, (place) => place * 60),
      ses_mina: several("ses_mina", 250, (place) => place * 10 + 1),
      ses_noel: several("ses_noel", 120, (place) => place * 20 + 2),
    };
    const { host, reads } = await open(index);
    reads.readerAtLiveEnd(false);
    host.asked.length = 0;
    await reads.loadEarlier();
    // One page a request: the one that let the conversation show more.
    expect(host.asked).toEqual(["ses_mina before"]);
    for (let page = 0; view().window.hasEarlier && page < 10; page += 1) await reads.loadEarlier();
    expect(host.asked).toEqual(["ses_mina before", "ses_mina before", "ses_noel before"]);
    expect(texts()).toEqual(allSaid(index));
    host.asked.length = 0;
    await reads.loadEarlier();
    expect(host.asked).toEqual([]);
  });

  it("leaves out nothing between what it shows, however the sessions' times fall together", async () => {
    // A small generator, so a run that fails is the same run again.
    let seed = 91;
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return Math.floor((seed / 2 ** 31) * below);
    };
    for (let round = 0; round < 40; round += 1) {
      const index: Record<string, ConversationItem[]> = {};
      let clock = 0;
      for (const sessionId of [LEAD, "ses_a", "ses_b", "ses_c"]) {
        let at = random(400) * 1_000;
        index[sessionId] = Array.from({ length: random(330) }, (_, place) => {
          at += 1 + random(random(4) === 0 ? 4_000 : 40) * 4;
          clock = Math.max(clock, at);
          return random(3) === 0 && sessionId !== LEAD
            ? handed(place, at)
            : message(sessionId, place, at);
        });
      }
      const { reads } = await open(index);
      reads.readerAtLiveEnd(false);
      const said = allSaid(index);
      for (let page = 0; page < 20; page += 1) {
        const shown = texts();
        const held = shown.length;
        const same = (one: readonly string[]) => one.toSorted().join("\n");
        expect(same(shown), `round ${round}, page ${page}`).toBe(
          same(said.slice(said.length - held)),
        );
        if (!view().window.hasEarlier) break;
        await reads.loadEarlier();
        // A request that brought no row would leave the list with nothing to ask again for.
        if (view().window.hasEarlier) expect(texts().length).toBeGreaterThan(held);
      }
      expect(texts()).toHaveLength(said.length);
      room?.close();
      useConversationStore.setState(useConversationStore.getInitialState());
    }
  });

  it("goes on past a page that shows in no row", async () => {
    const index = {
      [LEAD]: several(LEAD, 2, (place) => place * 5_000),
      ses_mina: Array.from({ length: 250 }, (_, place) =>
        place >= 30 && place < 150
          ? handed(place, place * 10 + 1)
          : message("ses_mina", place, place * 10 + 1),
      ),
    };
    const { host, reads } = await open(index);
    reads.readerAtLiveEnd(false);
    host.asked.length = 0;
    await reads.loadEarlier();
    expect(host.asked).toEqual(["ses_mina before", "ses_mina before"]);
    expect(texts()).toEqual(allSaid(index));
  });

  it("says that a joined agent's earlier page could not be read, and reads it only when asked again", async () => {
    const index = {
      [LEAD]: several(LEAD, 40, (place) => place * 60),
      ses_mina: several("ses_mina", 250, (place) => place * 10 + 1),
    };
    const { host, reads } = await open(index);
    reads.readerAtLiveEnd(false);
    host.failing.set("ses_mina", "request_timeout");
    await reads.loadEarlier();
    expect(useRoomStore.getState().earlierFailure).toEqual({
      sessionId: "ses_mina",
      before: "itm_150",
      code: "request_timeout",
    });
    expect(view().window.hasEarlier).toBe(true);
    host.failing.clear();
    host.asked.length = 0;
    await reads.loadEarlier();
    expect(host.asked).toEqual([]);
    await reads.retryEarlier();
    expect(host.asked).toEqual(["ses_mina before"]);
    expect(useRoomStore.getState().earlierFailure).toBeNull();
    expect(texts()[0]).toBe("ses_mina 50");
  });

  it("knows who asked a question said before the time it shows", async () => {
    const question: ConversationItem = {
      kind: "question",
      itemId: "itm_0",
      createdAtMs: 5,
      state: "streaming",
      questionId: "que_1",
      questions: [],
      outcome: null,
    } as unknown as ConversationItem;
    const index = {
      [LEAD]: several(LEAD, 250, (place) => place * 10 + 20),
      ses_mina: [question],
    };
    await open(index);
    const { window, speakers, lanes } = view();
    expect(window.items.map(({ itemId }) => itemId)).not.toContain("ses_mina:itm_0");
    expect(speakers.get("ses_mina:itm_0")).toBe("agt_ses_mina");
    expect(lanes.map(({ itemId }) => itemId)).toContain("ses_mina:itm_0");
  });
});

describe("a joined agent's session read again", () => {
  const index = () => ({
    [LEAD]: several(LEAD, 40, (place) => place * 60),
    ses_mina: several("ses_mina", 250, (place) => place * 10 + 1),
  });

  it("keeps the rows the reader read back to", async () => {
    const said = index();
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    await reads.loadEarlier();
    const before = texts();
    host.reconnect();
    await settle();
    expect(texts()).toEqual(before);
  });

  it("keeps what it heard live past its first page", async () => {
    const { host } = await open(index());
    for (let place = 250; place < 400; place += 1)
      host.say("ses_mina", message("ses_mina", place, place * 10 + 1));
    const before = texts();
    expect(before[0]).toBe("ses_mina 150");
    host.reconnect();
    await settle();
    expect(texts()).toEqual(before);
  });

  it("goes on from what a reader away from the end holds when more than a page was said meanwhile", async () => {
    const said = index();
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    // The lead goes on, and the reader reads its newest rows, past the joined agent's last.
    for (let place = 250; place < 480; place += 1)
      host.say("ses_mina", message("ses_mina", place, place * 10 + 1), true);
    const before = texts();
    host.reconnect();
    await settle();
    expect(texts()).toEqual(allSaid(said).slice(-texts().length));
    expect(texts()).toEqual(expect.arrayContaining(before));
    expect(view().window.hasLater).toBe(false);
  });

  it("starts at the newest page for a person at the live end, and still says more exists before", async () => {
    const said = index();
    const { host } = await open(said);
    for (let place = 250; place < 480; place += 1)
      host.say("ses_mina", message("ses_mina", place, place * 10 + 1), true);
    host.asked.length = 0;
    host.reconnect();
    await settle();
    // One read tells whether the index moved its items; none fills what was said meanwhile.
    expect(host.asked).toEqual(["ses_mina latest", "ses_mina after"]);
    expect(texts().at(-1)).toBe("ses_mina 479");
    expect(view().window).toMatchObject({ hasEarlier: true, hasLater: false });
    expect(texts()).toEqual(allSaid(said).slice(-texts().length));
  });

  it("says more exists later when a reader's lane is full, and reads down to it", async () => {
    const said = index();
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    for (let place = 250; place < 1_000; place += 1)
      host.say("ses_mina", message("ses_mina", place, place * 10 + 1));
    const lane = () => useRoomStore.getState().members.ses_mina?.window;
    expect(lane()?.items).toHaveLength(MAX_WINDOW_ITEMS);
    expect(view().window.hasLater).toBe(true);
    // What the lead says past the lane's end would stand over words that are not read.
    host.say(LEAD, message(LEAD, 40, 9_995));
    useConversationStore.setState(({ window }) => ({
      window: applyAppended(window, [message(LEAD, 40, 9_995)]),
    }));
    expect(texts()).not.toContain(`${LEAD} 40`);
    for (let page = 0; view().window.hasLater && page < 10; page += 1) await reads.loadLater();
    expect(texts()).toContain(`${LEAD} 40`);
    expect(texts()).toEqual(allSaid(said).slice(-texts().length));
  });

  it("keeps the rows shown past a full lane's last words as the next ones come", async () => {
    const said = index();
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    for (let place = 250; place < 750; place += 1)
      host.say("ses_mina", message("ses_mina", place, place * 10 + 1));
    // The lead goes on alone, and the reader reads that.
    useConversationStore.setState(({ window }) => ({
      window: applyAppended(window, several(LEAD, 60, (place) => 8_000 + place).slice(40)),
    }));
    const before = texts();
    expect(before.at(-1)).toBe(`${LEAD} 59`);
    host.say("ses_mina", message("ses_mina", 750, 9_000));
    expect(view().window.hasLater).toBe(true);
    expect(texts()).toEqual(before);
  });

  it("jumps to the newest page of every session", async () => {
    const said = index();
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    for (let place = 250; place < 1_000; place += 1)
      host.say("ses_mina", message("ses_mina", place, place * 10 + 1));
    host.failing.set("ses_mina", "request_timeout");
    expect(await reads.showLatest()).toBe(false);
    expect(useRoomStore.getState().latestFailure).toMatchObject({ code: "request_timeout" });
    host.failing.clear();
    expect(await reads.showLatest()).toBe(true);
    expect(texts().at(-1)).toBe("ses_mina 999");
    expect(view().window.hasLater).toBe(false);
  });
});
