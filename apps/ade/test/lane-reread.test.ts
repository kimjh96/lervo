// A joined agent's session read again, or attached to again, keeps the rows a reader read, follows the
// newest ones at the live end, and leaves out nothing in silence (pli_91375aeb, pli_5664835e).
import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useConversationStore } from "../src/features/conversation/model/store";
import {
  applyAppended,
  applyAttaching,
  applyPage,
  emptyWindow,
  followLatest,
  MAX_WINDOW_ITEMS,
} from "../src/features/conversation/model/window";
import {
  allSaid,
  follow,
  LEAD,
  leadSays,
  message,
  open,
  reattach,
  settle,
  several,
  texts,
  view,
} from "./joined-sessions";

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
    leadSays(host, message(LEAD, 40, 9_995));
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

  it("shows the newest side when a jump could not read one of the sessions", async () => {
    const said = index();
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    for (let place = 250; place < 1_000; place += 1)
      host.say("ses_mina", message("ses_mina", place, place * 10 + 1));
    for (let place = 40; place < 1_000; place += 1)
      leadSays(host, message(LEAD, place, 2_500 + place * 10));
    host.failing.set("ses_mina", "request_timeout");
    expect(await reads.showLatest()).toBe(false);
    // The lead's newest page and the joined agent's old end share no time.
    expect(texts().at(-1)).toBe(`${LEAD} 999`);
    expect(view().window.hasLater).toBe(true);
    host.failing.clear();
    expect(await reads.showLatest()).toBe(true);
    expect(texts()).toEqual(allSaid(said).slice(-texts().length));
  });
});

describe("a conversation attached to again", () => {
  /** What the conversation leaves out up to its last row, though it says nothing of it. */
  const leftOut = (said: Record<string, ConversationItem[]>) => {
    const shown = new Set(texts());
    const until = Math.max(...view().window.items.map(({ createdAtMs }) => createdAtMs));
    const heard = Object.values(said).map((items) =>
      items.filter(({ createdAtMs }) => createdAtMs <= until),
    );
    return allSaid(Object.fromEntries(heard.entries())).filter((text) => !shown.has(text));
  };

  for (const unheard of [60, 101, 230])
    it(`stands at the newest row of every session at the live end, after ${unheard} unheard from each`, async () => {
      const said = {
        [LEAD]: several(LEAD, 60, (place) => place * 10),
        ses_mina: several("ses_mina", 60, (place) => place * 10 + 1),
      };
      const { host, reads } = await open(said);
      reads.readerAtLiveEnd(true);
      for (let place = 60; place < 60 + unheard; place += 1) {
        host.say(LEAD, message(LEAD, place, place * 10), true);
        host.say("ses_mina", message("ses_mina", place, place * 10 + 1), true);
      }
      await reattach(host);
      expect(texts().at(-1)).toBe(`ses_mina ${59 + unheard}`);
      expect(texts()).toContain(`${LEAD} ${59 + unheard}`);
      expect(view().window.hasLater).toBe(false);
      expect(texts()).toEqual(allSaid(said).slice(-texts().length));
    });

  it("follows every session at the live end where an earlier page of one was read", async () => {
    const said = {
      [LEAD]: several(LEAD, 60, (place) => 1_900 + place * 10),
      ses_mina: several("ses_mina", 250, (place) => place * 10 + 1),
    };
    const { host, reads } = await open(said);
    // The list reads ahead of the first row while the person stands at the end.
    await reads.loadEarlier();
    expect(host.asked.at(-1)).toBe("ses_mina before");
    for (let place = 0; place < 450; place += 1) {
      // More than the lane has room for past what it holds.
      host.say(LEAD, message(LEAD, 60 + place, 2_510 + place * 10), true);
      host.say("ses_mina", message("ses_mina", 250 + place, 2_511 + place * 10), true);
    }
    await reattach(host);
    expect(texts().at(-1)).toBe("ses_mina 699");
    expect(view().window.hasLater).toBe(false);
    expect(texts()).toEqual(allSaid(said).slice(-texts().length));
  });

  it("says once that more exists later, and reads it, though a full lane's page fails twice", async () => {
    const said = {
      [LEAD]: several(LEAD, 60, (place) => place * 10),
      ses_mina: several("ses_mina", 60, (place) => place * 10 + 1),
    };
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    for (let place = 60; place < 800; place += 1)
      host.say("ses_mina", message("ses_mina", place, place * 10 + 1));
    const before = texts();
    host.failing.set("ses_mina", "request_timeout");
    await reattach(host);
    await reattach(host);
    expect(texts()).toEqual(before);
    expect(view().window.hasLater).toBe(true);
    host.failing.clear();
    for (let page = 0; view().window.hasLater && page < 10; page += 1) await reads.loadLater();
    expect(texts()).toEqual(allSaid(said).slice(-texts().length));
  });

  for (const [first, unheard] of [
    [0, 120],
    [1, 120],
    // More than a window holds, so the newest page does not reach what was shown.
    [0, 700],
  ] as const)
    it(`keeps a reader's rows when an agent that joined with ${first} said spoke ${unheard} unheard`, async () => {
      const at = (place: number) => 600 + place * 10 + 1;
      const said = {
        [LEAD]: several(LEAD, 60, (place) => place * 10),
        ses_mina: several("ses_mina", first, at),
      };
      const { host, reads } = await open(said);
      for (let place = first; place < 17; place += 1)
        host.say("ses_mina", message("ses_mina", place, at(place)));
      reads.readerAtLiveEnd(false);
      const before = texts();
      expect(before).toHaveLength(77);
      for (let place = 17; place < 17 + unheard; place += 1)
        host.say("ses_mina", message("ses_mina", place, at(place)), true);
      await reattach(host);
      expect(texts()).toEqual(expect.arrayContaining(before));
      expect(leftOut(said)).toEqual([]);
    });

  it("keeps a reader's rows when an agent with more than a page joins", async () => {
    const said: Record<string, ConversationItem[]> = {
      [LEAD]: several(LEAD, 60, (place) => place * 60),
    };
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    const before = texts();
    host.index.ses_mina = several("ses_mina", 250, (place) => place * 10 + 1);
    await follow(["ses_mina"]);
    expect(texts()).toEqual(expect.arrayContaining(before));
    expect(leftOut(said)).toEqual([]);
  });

  it("leaves out nothing it does not say after a read that failed and more than a window unheard", async () => {
    const said = {
      [LEAD]: several(LEAD, 20, (place) => place * 10),
      ses_mina: several("ses_mina", 20, (place) => place * 10 + 1),
    };
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    let place = 20;
    const unheard = (count: number) => {
      for (const end = place + count; place < end; place += 1)
        host.say("ses_mina", message("ses_mina", place, place * 10 + 1), true);
    };
    unheard(50);
    host.failing.set("ses_mina", "request_timeout");
    await reattach(host);
    // Past everything the joined agent says, so its lane ends before what shows.
    for (let at = 20; at < 60; at += 1) leadSays(host, message(LEAD, at, 7_900 + at));
    host.failing.clear();
    unheard(700);
    await reattach(host);
    expect(leftOut(said)).toEqual([]);
    for (let page = 0; view().window.hasLater && page < 10; page += 1) await reads.loadLater();
    expect(texts()).toEqual(allSaid(said).slice(-texts().length));
  });

  it("holds a session that fell behind on a connection that went on to what it heard", async () => {
    const said = {
      [LEAD]: several(LEAD, 20, (place) => place * 10),
      ses_mina: several("ses_mina", 20, (place) => place * 10 + 1),
    };
    const { host, reads } = await open(said);
    reads.readerAtLiveEnd(false);
    for (let place = 20; place < 720; place += 1)
      host.say("ses_mina", message("ses_mina", place, place * 10 + 1), true);
    // The lead's rows went on showing past words of the joined agent that never came.
    leadSays(host, message(LEAD, 20, 7_150));
    host.dropped("ses_mina");
    await settle();
    expect(leftOut(said)).toEqual([]);
    expect(view().window.hasLater).toBe(true);
  });
});

describe("the newest page for a person at the live end", () => {
  const items = several("ses_mina", 400, (place) => place * 10);
  const page = (start: number, end: number) => ({
    items: items.slice(start, end),
    hasEarlier: start > 0,
    hasLater: false,
  });
  /** Holds the first 100 items, and heard item `heard` on an attach that was lost before its page. */
  const heardOne = (heard: number) =>
    applyAppended(
      applyAttaching(applyPage(emptyWindow, page(0, 100), "latest")),
      items.slice(heard, heard + 1),
    );

  it("waits for no item heard before the page's first one", () => {
    const window = followLatest(heardOne(110), { ...page(300, 400), throughSequence: 9 });
    expect(window).toMatchObject({ hasEarlier: true, hasLater: false });
    expect(window.items).toHaveLength(100);
  });

  it("still says more exists later when the page may have been read before what was heard", () => {
    expect(followLatest(heardOne(399), page(299, 399))).toMatchObject({
      hasLater: true,
      arrivedLater: "itm_399",
    });
  });
});
