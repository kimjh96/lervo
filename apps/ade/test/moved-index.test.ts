import type { ClientMessage, ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { ConversationController } from "../src/features/conversation/model/controller";
import { RecentWindows } from "../src/features/conversation/model/recent";
import { roomView } from "../src/features/conversation/model/room";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { rowOf } from "../src/features/conversation/model/row-names";
import { useConversationStore } from "../src/features/conversation/model/store";
import {
  applyPage,
  emptyWindow,
  MAX_WINDOW_ITEMS,
  PAGE_ITEMS,
} from "../src/features/conversation/model/window";
import {
  type HostTransport,
  SessionHostClient,
  type ShellMessage,
} from "../src/platform/session-host";
import { reachedHost } from "./reached-host";

/** What a conversation says, in order: each message's words, whose whole part is its moment. */
type Said = readonly number[];

const said = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, at) => from + at);

/** `all` with `more` put in at `at`, as a restarted session host puts what its index lacked. */
const putIn = (all: Said, at: number, more: Said): number[] => [
  ...all.slice(0, at),
  ...more,
  ...all.slice(at),
];

const itemAt = (index: Said, place: number): ConversationItem => ({
  kind: "agent_message",
  itemId: `i${place.toString(16)}`,
  createdAtMs: 1_000 + Math.floor(index[place] ?? 0),
  state: "complete",
  text: `m${index[place]}`,
});

/**
 * A session host whose items are named by their places in its index, as the real one's are, which
 * a test can start again with another index. It answers ranges as `session-core/src/paging.rs` does.
 */
async function hostOf(first: Said) {
  let index = first;
  let emit: (message: ShellMessage) => void = () => undefined;
  const ranges: ClientMessage[] = [];
  /** Runs once a read from an item is answered. */
  let onRead: (() => void) | undefined;
  const range = (message: Extract<ClientMessage, { kind: "conversation.range" }>): HostMessage => {
    const { requestId, sessionId, anchorItemId, direction, limit } = message;
    const total = index.length;
    const place = anchorItemId === undefined ? undefined : parseInt(anchorItemId.slice(1), 16);
    if (place !== undefined && place >= total)
      return { kind: "request.failed", requestId, code: "range_invalid", parameters: {} };
    const after = direction === "after";
    const start = after ? (place ?? -1) + 1 : Math.max(0, (place ?? total) - limit);
    const end = after ? Math.min(total, start + limit) : (place ?? total);
    return {
      kind: "conversation.page",
      requestId,
      sessionId,
      items: said(start, end).map((at) => itemAt(index, at)),
      hasEarlier: start > 0,
      hasLater: end < total,
    };
  };
  const transport: HostTransport = {
    async connect(onControl) {
      emit = onControl;
      onControl(reachedHost);
    },
    async send(message) {
      if (message.kind !== "conversation.range") return;
      ranges.push(message);
      const answer = range(message);
      queueMicrotask(() => {
        emit(answer);
        if (message.anchorItemId === undefined) return;
        onRead?.();
        onRead = undefined;
      });
    },
  };
  const client = new SessionHostClient(transport);
  client.start();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  await settle();
  const controller = new ConversationController(
    client,
    { pagesNameSequence: () => false, workspaceId: "wsp_1", sessionId: "ses_1" },
    (run) => run(),
    new RecentWindows(),
  );
  await controller.open();
  return {
    controller,
    ranges,
    settle,
    /** Says the item at the end of the index live. */
    say: (more: number) => {
      index = [...index, more];
      const items = [itemAt(index, index.length - 1)];
      emit({ kind: "conversation.appended", sessionId: "ses_1", sequence: index.length, items });
    },
    /** Starts again with `next` as its index; the interface attaches once it is reached. */
    restart: async (next: Said, meanwhile?: () => void) => {
      index = next;
      emit({ kind: "session.resync_required", sessionId: "ses_1" });
      meanwhile?.();
      await settle();
    },
    emit: (message: HostMessage) => emit(message),
    afterNextRead: (run: () => void) => (onRead = run),
  };
}

const window = () => useConversationStore.getState().window;
const words = () =>
  window().items.map((item) => ("text" in item ? Number(item.text.slice(1)) : -1));
/** The row each message stands in, by what it says. */
const rows = () => new Map(window().items.map((item, at) => [words()[at], rowOf(item)]));

/** Whether what shows is one unbroken stretch of `index`: none twice, none left out. */
const unbroken = (index: Said) => {
  const shows = words();
  const start = index.indexOf(shows[0] ?? -1);
  expect(shows).toEqual(index.slice(start, start + shows.length));
  expect(window().items.map(({ itemId }) => itemId)).toEqual(
    shows.map((_, at) => `i${(start + at).toString(16)}`),
  );
  expect(new Set(rows().values()).size).toBe(shows.length);
};

/** Every message that showed before and still does stands in the row it had. */
const keptRows = (before: ReadonlyMap<number | undefined, string>) => {
  const now = rows();
  const stay = [...before].filter(([word]) => now.has(word));
  expect(stay.map(([word]) => now.get(word))).toEqual(stay.map(([, row]) => row));
  return stay.length;
};

const MISSED = [9_001, 9_002];

describe("a session host that starts again with items put into its index (pli_17557521)", () => {
  for (const [size, at] of [
    [60, 20],
    [150, 60],
    [150, 20],
    [150, 148],
  ] as const)
    it(`shows each message once, in its row: ${size}, two more at ${at}`, async () => {
      const first = said(0, size);
      const host = await hostOf(first);
      const before = rows();
      const next = putIn(first, at, MISSED);
      await host.restart(next);
      unbroken(next);
      expect(words().at(-1)).toBe(size - 1);
      expect(window().hasLater).toBe(false);
      keptRows(before);
      host.controller.close();
    });

  it("keeps the place of a reader who stands in the history they read back", async () => {
    const first = said(0, 450);
    const host = await hostOf(first);
    await host.controller.loadEarlier();
    await host.controller.loadEarlier();
    host.controller.readerAtLiveEnd(false);
    const before = rows();
    expect(before.size).toBe(300);
    // Put in before the window, in the history read back, and near its end.
    const next = putIn(putIn(putIn(first, 440, [9_003]), 200, [9_002]), 20, [9_001]);
    await host.restart(next);
    unbroken(next);
    expect(keptRows(before)).toBe(before.size);
    expect(window().readBack).toBe(true);
    expect(window().hasEarlier).toBe(true);
    // The history goes on from there both ways, each row with a name of its own.
    await host.controller.loadEarlier();
    host.say(5_000);
    await host.settle();
    unbroken([...next, 5_000]);
    host.controller.close();
  });

  it("finds the move when more arrived than one page holds", async () => {
    const first = said(0, 150);
    const host = await hostOf(first);
    const next = [...putIn(first, 80, MISSED), ...said(1_000, 1_000 + PAGE_ITEMS + 20)];
    await host.restart(next);
    unbroken(next);
    expect(words().at(-1)).toBe(1_000 + PAGE_ITEMS + 19);
    host.controller.close();
  });

  for (const size of [60, 150])
    it(`finds that move among last items of one moment: ${size}`, async () => {
      // The last four share their moment, so after the move a neighbour like it stands at each place.
      const last = size - 1;
      const first = [...said(0, size), last + 0.25, last + 0.5, last + 0.75];
      const host = await hostOf(first);
      const next = [...putIn(first, 20, [9_001]), ...said(1_000, 1_000 + PAGE_ITEMS + 20)];
      await host.restart(next);
      unbroken(next);
      expect(words().at(-1)).toBe(1_000 + PAGE_ITEMS + 19);
      host.controller.close();
    });

  it("follows the newest page at the live end when nothing moved, though more arrived than it holds", async () => {
    const first = said(0, 150);
    const host = await hostOf(first);
    const next = [...first, ...said(1_000, 1_000 + PAGE_ITEMS + 20)];
    await host.restart(next);
    expect(words()).toEqual(next.slice(-PAGE_ITEMS));
    expect(window()).toMatchObject({ hasEarlier: true, hasLater: false });
    await host.controller.loadEarlier();
    unbroken(next);
    host.controller.close();
  });

  it("keeps a reader's rows as they are when nothing moved, though more arrived than one page holds", async () => {
    const first = said(0, 150);
    const host = await hostOf(first);
    host.controller.readerAtLiveEnd(false);
    const before = rows();
    const next = [...first, ...said(1_000, 1_000 + PAGE_ITEMS + 20)];
    await host.restart(next);
    expect(rows()).toEqual(before);
    expect(window().hasLater).toBe(true);
    await host.controller.loadLater();
    await host.controller.loadLater();
    unbroken(next);
    expect(window().hasLater).toBe(false);
    host.controller.close();
  });

  it("asks nothing more of a session whose items kept their places", async () => {
    const host = await hostOf(said(0, 150));
    const asked = host.ranges.length;
    await host.restart([...said(0, 150), 1_000]);
    expect(host.ranges.length - asked).toBe(1);
    unbroken([...said(0, 150), 1_000]);
    host.controller.close();
  });

  it("shows what the index holds when it holds fewer items now", async () => {
    const first = said(0, 60);
    const host = await hostOf(first);
    const before = rows();
    const next = [...first.slice(0, 57), 59];
    await host.restart(next);
    unbroken(next);
    expect(words()).toEqual(next);
    keptRows(before);
    // The places the last rows had go to other messages now, which stand in rows of their own.
    host.say(5_000);
    host.say(5_001);
    host.say(5_002);
    unbroken([...next, 5_000, 5_001, 5_002]);
    host.controller.close();
  });

  it("lets no live item of the new index take the row of another message before the page", async () => {
    const first = said(0, 60);
    const host = await hostOf(first);
    const next = putIn(first, 20, MISSED);
    const during: number[][] = [];
    await host.restart(next, () => {
      // The attach repeats the item still growing: what stood at its place was another message.
      host.emit({
        kind: "conversation.appended",
        sessionId: "ses_1",
        sequence: 99,
        items: [itemAt(next, 40)],
      });
      host.emit({
        kind: "conversation.delta",
        sessionId: "ses_1",
        sequence: 100,
        itemId: "i28",
        append: " and more",
      });
      during.push(words());
      expect(window().grown).toBeUndefined();
    });
    expect(during).toEqual([first]);
    unbroken(next);
    host.controller.close();
  });

  it("holds what the session says while it reads the moved items again", async () => {
    const first = said(0, 150);
    const host = await hostOf(first);
    // More than one page arrived, so the end's place is read, and then something more is said.
    const next = [...putIn(first, 80, MISSED), ...said(1_000, 1_000 + PAGE_ITEMS + 20)];
    host.afterNextRead(() => host.say(5_000));
    await host.restart(next);
    unbroken([...next, 5_000]);
    expect(words().at(-1)).toBe(5_000);
    host.controller.close();
  });

  it("gives no message the row of another when it jumps to the end after a move", async () => {
    // A full window whose reader stands away takes no more, so its end is a jump away again.
    const first = said(0, MAX_WINDOW_ITEMS);
    const host = await hostOf(first);
    while (window().hasEarlier) await host.controller.loadEarlier();
    host.controller.readerAtLiveEnd(false);
    const moved = putIn(first, 80, MISSED);
    await host.restart(moved);
    host.say(5_000);
    const next = [...moved, 5_000];
    expect(window().hasLater).toBe(true);
    const before = new Map([...rows()].map(([word, row]) => [row, word]));
    expect(await host.controller.showLatest()).toBe(true);
    unbroken(next);
    const taken = [...rows()].filter(([word, row]) => before.has(row) && before.get(row) !== word);
    expect(taken).toEqual([]);
    host.controller.close();
  });

  it("shows no message twice whatever moved, wherever the reader stands", async () => {
    // A small generator with a fixed seed, so a failure comes again.
    let seed = 17_557_521;
    const upTo = (most: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % most;
    };
    for (let round = 0; round < 120; round += 1) {
      const first = said(0, 1 + upTo(420));
      const host = await hostOf(first);
      for (let page = upTo(4); page > 0; page -= 1) await host.controller.loadEarlier();
      const away = upTo(2) === 1;
      host.controller.readerAtLiveEnd(!away);
      const before = rows();
      let next: number[] = [...first];
      // Items go or come: one of each before the newest page moves nothing it could tell by.
      if (upTo(4) === 0) next.splice(upTo(next.length), 1 + upTo(3));
      else
        for (let more = upTo(5); more > 0; more -= 1)
          next = putIn(next, upTo(next.length + 1), [10_000 + round * 10 + more]);
      next.push(...said(20_000, 20_000 + upTo(3) * upTo(130)));
      await host.restart(next);
      unbroken(next);
      if (away) {
        const stay = [...before.keys()].filter((word) => next.includes(word ?? -1));
        expect(keptRows(before)).toBe(stay.length);
      } else keptRows(before);
      while (window().hasLater) await host.controller.loadLater();
      await host.controller.loadEarlier();
      host.say(30_000);
      unbroken([...next, 30_000]);
      host.controller.close();
    }
  }, 60_000);
});

describe("a lead that fell behind while another agent's rows stand after its last", () => {
  /** The words shown, with those of a joined agent that spoke after all the lead said. */
  const shown = () =>
    roomView(window(), "agt_lead", Object.values(useRoomStore.getState().members)).window;

  for (const unheard of [20, PAGE_ITEMS, 180, 700])
    it(`keeps the rows a reader reads, with ${unheard} items unheard`, async () => {
      const first = said(0, 50);
      const host = await hostOf(first);
      const theirs = said(1_000, 1_090);
      const page = {
        items: theirs.map((_, place) => itemAt(theirs, place)),
        hasEarlier: false,
        hasLater: false,
      };
      const lane = applyPage(emptyWindow, page, "latest");
      useRoomStore.setState({
        members: { ses_2: { sessionId: "ses_2", agentId: "agt_2", window: lane } },
      });
      host.controller.readerAtLiveEnd(false);
      const before = shown().items.map(({ createdAtMs }) => createdAtMs);
      expect(before).toHaveLength(140);
      const asked = host.ranges.length;
      const next = [...first, ...said(2_000, 2_000 + unheard)];
      await host.restart(next);
      const after = shown().items.map(({ createdAtMs }) => createdAtMs);
      expect(after.slice(0, 140)).toEqual(before);
      // The newest page, one that tells whether items moved, and one past the rows shown.
      expect(host.ranges.length - asked).toBeLessThanOrEqual(3);
      for (let more = 0; shown().hasLater && more < 10; more += 1)
        await host.controller.loadLater();
      unbroken(next);
      expect(words().at(-1)).toBe(2_000 + unheard - 1);
      host.controller.close();
      useRoomStore.setState(useRoomStore.getInitialState());
    });
});
