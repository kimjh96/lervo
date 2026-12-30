import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { DeltaBuffer } from "../src/features/conversation/model/deltas";
import {
  applyAppended,
  applyAttachFailed,
  applyAttaching,
  applyDelta,
  applyLatest,
  applyPage,
  applyReaderAtLiveEnd,
  applyRevisitFailed,
  emptyWindow,
  MAX_WINDOW_ITEMS,
  PAGE_ITEMS,
  settled,
} from "../src/features/conversation/model/window";

function agent(
  position: number,
  text = `item ${position}`,
  state: "streaming" | "complete" = "complete",
): ConversationItem {
  return {
    kind: "agent_message",
    itemId: `i${position.toString(16)}`,
    createdAtMs: position,
    state,
    text,
  };
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => agent(from + index));

describe("the conversation window", () => {
  it("loads the newest page and extends it with earlier pages", () => {
    const latest = applyPage(
      emptyWindow,
      { items: range(100, 200), hasEarlier: true, hasLater: false },
      "latest",
    );
    const earlier = applyPage(
      latest,
      { items: range(0, 100), hasEarlier: false, hasLater: true },
      "before",
      agent(100).itemId,
    );
    expect(earlier.items).toHaveLength(200);
    expect(earlier.items[0]?.itemId).toBe("i0");
    expect(earlier.hasEarlier).toBe(false);
    expect(earlier.hasLater).toBe(false);
  });

  it("puts an item it holds in its place, and one it does not at the end, each once", () => {
    const window = { items: range(0, 3), hasEarlier: false, hasLater: false };
    const again = applyAppended(window, [agent(1, "changed"), agent(3, "first"), agent(3, "last")]);
    expect(again.items).toEqual([agent(0), agent(1, "changed"), agent(2), agent(3, "last")]);
  });

  it("drops its oldest items at the live end, and keeps its newest while the user reads back", () => {
    let window = applyPage(
      emptyWindow,
      { items: range(0, MAX_WINDOW_ITEMS), hasEarlier: false, hasLater: false },
      "latest",
    );
    window = applyAppended(window, [agent(MAX_WINDOW_ITEMS)]);
    expect(window.items).toHaveLength(MAX_WINDOW_ITEMS);
    expect(window.items[0]?.itemId).toBe("i1");
    expect(window.hasEarlier).toBe(true);
    const back = applyPage(
      window,
      { items: [agent(0)], hasEarlier: false, hasLater: true },
      "before",
      agent(1).itemId,
    );
    // The list lays out from its end, so dropping the newest items would move every row read.
    expect(back.items).toHaveLength(MAX_WINDOW_ITEMS + 1);
    expect(back.items[0]?.itemId).toBe("i0");
    expect(back.items.at(-1)?.itemId).toBe(agent(MAX_WINDOW_ITEMS).itemId);
    expect(back.hasLater).toBe(false);
  });

  it("drops no row an arrival would push out while the reader reads back, and waits past the bound", () => {
    let window = applyPage(
      emptyWindow,
      { items: range(1, MAX_WINDOW_ITEMS + 1), hasEarlier: true, hasLater: false },
      "latest",
    );
    window = applyPage(
      window,
      { items: [agent(0)], hasEarlier: false, hasLater: true },
      "before",
      agent(1).itemId,
    );
    const arrived = agent(MAX_WINDOW_ITEMS + 1);
    window = applyAppended(window, [arrived]);
    // Trimmed, the row a reader resting at the window's start read would leave under them; past
    // the bound, the arrival waits in the index for the later page instead.
    expect(window.items).toHaveLength(MAX_WINDOW_ITEMS + 1);
    expect(window.items[0]?.itemId).toBe("i0");
    expect(window.items.at(-1)?.itemId).toBe(agent(MAX_WINDOW_ITEMS).itemId);
    expect(window.hasLater).toBe(true);
    expect(window.readBack).toBe(true);
    const latest = applyPage(
      window,
      { items: range(2, MAX_WINDOW_ITEMS + 2), hasEarlier: true, hasLater: false },
      "latest",
    );
    const grown = applyAppended(latest, [agent(MAX_WINDOW_ITEMS + 2)]);
    expect(grown.items).toHaveLength(MAX_WINDOW_ITEMS);
    expect(grown.items[0]?.itemId).toBe(agent(3).itemId);
  });

  it("ends reading back once the reader scrolls back down to the live end", () => {
    let window = applyPage(
      emptyWindow,
      { items: range(1, MAX_WINDOW_ITEMS + 1), hasEarlier: true, hasLater: false },
      "latest",
    );
    window = applyPage(
      window,
      { items: [agent(0)], hasEarlier: false, hasLater: true },
      "before",
      agent(1).itemId,
    );
    expect(window.readBack).toBe(true);
    window = applyReaderAtLiveEnd(window, true);
    // At the live end the rows dropped at the list's start are out of sight, so the bound holds.
    expect(window.readBack).toBe(false);
    expect(window.items).toHaveLength(MAX_WINDOW_ITEMS);
    expect(window.items[0]?.itemId).toBe(agent(1).itemId);
    expect(window.hasEarlier).toBe(true);
    // The owner's own message and the agent's answer show at once, and the live end follows.
    const sent = agent(MAX_WINDOW_ITEMS + 1);
    window = applyAppended(window, [sent]);
    expect(window.items.at(-1)?.itemId).toBe(sent.itemId);
    expect(window.items).toHaveLength(MAX_WINDOW_ITEMS);
    expect(window.hasLater).toBe(false);
    expect(applyReaderAtLiveEnd(window, true)).toBe(window);
  });

  it("does not end reading back while the window stops before the live end", () => {
    const window = {
      ...applyPage(
        emptyWindow,
        { items: range(0, 10), hasEarlier: false, hasLater: true },
        "latest",
      ),
      readBack: true,
    };
    expect(applyReaderAtLiveEnd(window, true)).toBe(window);
  });

  it("drops no item from when the reader leaves the live end until they read down to it", () => {
    let window = applyPage(
      emptyWindow,
      { items: range(0, MAX_WINDOW_ITEMS), hasEarlier: true, hasLater: false },
      "latest",
    );
    window = applyReaderAtLiveEnd(window, false);
    expect(window.readBack).toBe(true);
    expect(applyReaderAtLiveEnd(window, false)).toBe(window);
    // A busy agent sends a whole window's worth while the reader reads above the end.
    window = applyAppended(window, range(MAX_WINDOW_ITEMS, 2 * MAX_WINDOW_ITEMS));
    expect(window.items).toEqual(range(0, MAX_WINDOW_ITEMS));
    expect(window.hasLater).toBe(true);
    // Standing at the window's end is not the live end yet: the arrivals wait in later pages.
    expect(applyReaderAtLiveEnd(window, true)).toBe(window);
    for (let from = MAX_WINDOW_ITEMS; window.hasLater; from += PAGE_ITEMS) {
      const to = Math.min(from + PAGE_ITEMS, 2 * MAX_WINDOW_ITEMS);
      window = applyPage(
        window,
        { items: range(from, to), hasEarlier: true, hasLater: to < 2 * MAX_WINDOW_ITEMS },
        "after",
        agent(from - 1).itemId,
      );
      expect(window.items).toHaveLength(MAX_WINDOW_ITEMS);
    }
    window = applyReaderAtLiveEnd(window, true);
    expect(window.readBack).toBe(false);
    expect(window.items).toEqual(range(MAX_WINDOW_ITEMS, 2 * MAX_WINDOW_ITEMS));
  });

  it("holds the bound while away, however many items arrive", () => {
    for (const arriving of [1, 99, PAGE_ITEMS, MAX_WINDOW_ITEMS - 1, MAX_WINDOW_ITEMS, 5_000]) {
      for (const held of [0, 1, PAGE_ITEMS, MAX_WINDOW_ITEMS]) {
        let window = applyReaderAtLiveEnd(
          applyPage(
            emptyWindow,
            { items: range(0, held), hasEarlier: false, hasLater: false },
            "latest",
          ),
          false,
        );
        // Live items come one by one and in bursts, as a busy agent sends them.
        for (let from = held; from < held + arriving; from += 7)
          window = applyAppended(window, range(from, Math.min(from + 7, held + arriving)));
        const joined = Math.min(held + arriving, MAX_WINDOW_ITEMS);
        expect(window.items).toEqual(range(0, joined));
        expect(window.hasLater).toBe(held + arriving > MAX_WINDOW_ITEMS);
        expect(window.arrivedLater).toBe(
          held + arriving > MAX_WINDOW_ITEMS ? agent(held + arriving - 1).itemId : undefined,
        );
        expect(window.readBack).toBe(true);
      }
    }
  });

  it("reaches the live end only with the item that arrived before the later page", () => {
    let window = applyPage(
      emptyWindow,
      { items: range(0, MAX_WINDOW_ITEMS), hasEarlier: false, hasLater: true },
      "latest",
    );
    window = applyReaderAtLiveEnd(window, false);
    const ask = agent(MAX_WINDOW_ITEMS - 1).itemId;
    // The session host read the request before item 650 arrived, and sent 650 at once, before the
    // page that answers for the conversation without it.
    window = applyAppended(window, [agent(650)]);
    expect(window.items).toEqual(range(0, MAX_WINDOW_ITEMS));
    window = applyPage(
      window,
      { items: range(MAX_WINDOW_ITEMS, 650), hasEarlier: true, hasLater: false },
      "after",
      ask,
    );
    expect(window.hasLater).toBe(true);
    expect(window.arrivedLater).toBe(agent(650).itemId);
    window = applyAppended(window, [agent(651), agent(652)]);
    window = applyPage(
      window,
      { items: range(650, 652), hasEarlier: true, hasLater: false },
      "after",
      agent(649).itemId,
    );
    expect(window.hasLater).toBe(true);
    expect(window.arrivedLater).toBe(agent(652).itemId);
    window = applyPage(
      window,
      { items: range(652, 653), hasEarlier: true, hasLater: false },
      "after",
      agent(651).itemId,
    );
    expect(window.hasLater).toBe(false);
    expect(window.arrivedLater).toBeUndefined();
    window = applyReaderAtLiveEnd(window, true);
    expect(window.items).toEqual(range(653 - MAX_WINDOW_ITEMS, 653));
    window = applyAppended(window, [agent(653)]);
    expect(window.items.at(-1)).toEqual(agent(653));
  });

  it("keeps the bound from the oldest items through the later pages read while away", () => {
    let window = applyPage(
      emptyWindow,
      { items: range(0, MAX_WINDOW_ITEMS), hasEarlier: false, hasLater: true },
      "latest",
    );
    window = applyReaderAtLiveEnd(window, false);
    window = applyPage(
      window,
      { items: range(MAX_WINDOW_ITEMS, MAX_WINDOW_ITEMS + 100), hasEarlier: true, hasLater: false },
      "after",
      agent(MAX_WINDOW_ITEMS - 1).itemId,
    );
    // The reader asked for it from the window's end, the far side from the items it drops.
    expect(window.readBack).toBe(true);
    expect(window.items).toEqual(range(100, MAX_WINDOW_ITEMS + 100));
    expect(window.hasEarlier).toBe(true);
    expect(window.hasLater).toBe(false);
  });

  it("keeps every earlier page read while away, and keeps the bound again at the live end", () => {
    const newest = 3 * MAX_WINDOW_ITEMS;
    let window = applyPage(
      emptyWindow,
      { items: range(newest - PAGE_ITEMS, newest), hasEarlier: true, hasLater: false },
      "latest",
    );
    window = applyReaderAtLiveEnd(window, false);
    // The reader reads up to the conversation's first item, a page at a time.
    for (let to = newest - PAGE_ITEMS; window.hasEarlier; to -= PAGE_ITEMS) {
      const first = window.items[0] as ConversationItem;
      window = applyPage(
        window,
        {
          items: range(Math.max(0, to - PAGE_ITEMS), to),
          hasEarlier: to > PAGE_ITEMS,
          hasLater: true,
        },
        "before",
        first.itemId,
      );
      // The list lays out from its end, so the window drops none of the rows below the reader.
      expect(window.items).toEqual(range(Math.max(0, to - PAGE_ITEMS), newest));
      expect(window.hasLater).toBe(false);
      expect(window.readBack).toBe(true);
    }
    // At the live end the rows dropped at the list's start are out of sight, so the bound holds.
    window = applyReaderAtLiveEnd(window, true);
    expect(window.readBack).toBe(false);
    expect(window.items).toEqual(range(newest - MAX_WINDOW_ITEMS, newest));
    expect(window.hasEarlier).toBe(true);
  });

  it("takes an earlier page whole from the live end, where the reader has nothing below", () => {
    let window = applyPage(
      emptyWindow,
      {
        items: range(PAGE_ITEMS, PAGE_ITEMS + MAX_WINDOW_ITEMS),
        hasEarlier: true,
        hasLater: false,
      },
      "latest",
    );
    window = applyPage(
      window,
      { items: range(0, PAGE_ITEMS), hasEarlier: false, hasLater: true },
      "before",
      agent(PAGE_ITEMS).itemId,
    );
    expect(window.items).toEqual(range(0, PAGE_ITEMS + MAX_WINDOW_ITEMS));
    expect(window.hasLater).toBe(false);
  });

  it("takes the newest page's items by the same rule as items that arrive live", () => {
    let window = applyPage(
      emptyWindow,
      { items: range(100, 200), hasEarlier: true, hasLater: false },
      "latest",
    );
    window = applyPage(
      window,
      { items: range(0, 100), hasEarlier: false, hasLater: true },
      "before",
      agent(100).itemId,
    );
    const newest = { items: range(150, 210), hasEarlier: true, hasLater: false };
    const reading = applyLatest(window, newest);
    expect(reading.items.at(-1)?.itemId).toBe(agent(209).itemId);
    expect(reading.hasLater).toBe(false);
    expect(reading).toEqual(applyAppended(window, range(200, 210)));
    const missed = applyLatest(window, {
      items: range(205, 210),
      hasEarlier: true,
      hasLater: false,
    });
    expect(missed.items.at(-1)?.itemId).toBe(agent(199).itemId);
    expect(missed.hasLater).toBe(true);
  });

  it("joins a page only at the edge it was read from", () => {
    const window = applyPage(
      emptyWindow,
      { items: range(100, 200), hasEarlier: true, hasLater: true },
      "latest",
    );
    const earlier = { items: range(0, 100), hasEarlier: false, hasLater: true };
    const later = { items: range(200, 300), hasEarlier: true, hasLater: false };
    expect(applyPage(window, earlier, "before", agent(101).itemId)).toBe(window);
    expect(applyPage(window, later, "after", agent(198).itemId)).toBe(window);
    expect(applyPage(window, later, "after", agent(199).itemId).items).toHaveLength(200);
  });

  it("completes a streaming item by replacing it, and appends live items only at the live end", () => {
    let window = applyPage(
      emptyWindow,
      { items: [agent(1, "Hel", "streaming")], hasEarlier: false, hasLater: false },
      "latest",
    );
    window = applyDelta(window, "i1", "lo");
    expect(settled(window).items[0]).toMatchObject({ text: "Hello", state: "streaming" });
    window = applyAppended(window, [agent(1, "Hello", "complete"), agent(2)]);
    expect(window.items.map((item) => [item.itemId, item.state])).toEqual([
      ["i1", "complete"],
      ["i2", "complete"],
    ]);
    const reading = { ...window, hasLater: true };
    expect(applyAppended(reading, [agent(3)]).items).toHaveLength(2);
    expect(applyDelta(window, "i9", "lost")).toBe(window);
  });

  it("keeps its rows as they are while a reply grows, however many it holds", () => {
    const before = applyPage(
      emptyWindow,
      {
        items: [...range(1, 100), agent(100, "Hel", "streaming")],
        hasEarlier: true,
        hasLater: false,
      },
      "latest",
    );
    const after = applyDelta(applyDelta(before, "i64", "l"), "i64", "o");
    expect(after.items).toBe(before.items);
    expect(settled(after).items.at(-1)).toMatchObject({ text: "Hello" });
  });

  it("takes a reply's text into its row with each item that arrives, and grows it from there", () => {
    const start = applyPage(
      emptyWindow,
      { items: [agent(1), agent(2, "Hel", "streaming")], hasEarlier: true, hasLater: false },
      "latest",
    );
    const grown = applyDelta(start, "i2", "l");
    const page = { hasEarlier: false, hasLater: false };
    const steps = [
      applyPage(grown, { ...page, items: [agent(0)] }, "before", "i1"),
      applyLatest(grown, { ...page, items: [agent(1)] }),
      applyAppended(grown, [agent(3)]),
    ];
    for (const window of steps) {
      expect(window.items.find((item) => item.itemId === "i2")).toMatchObject({ text: "Hell" });
      const next = settled(applyDelta(window, "i2", "o"));
      expect(next.items.find((item) => item.itemId === "i2")).toMatchObject({ text: "Hello" });
    }
    // The whole reply replaces what grew.
    const whole = applyAppended(grown, [agent(2, "Hello!")]);
    expect(settled(whole).items.at(-1)).toMatchObject({ text: "Hello!", state: "complete" });
  });
});

describe("the newest page of a session the window already shows", () => {
  // The window the reader holds: two earlier pages loaded above the newest one.
  const read = applyPage(
    emptyWindow,
    { items: range(100, 300), hasEarlier: true, hasLater: false },
    "latest",
  );

  it("keeps the window and adds only the items after its end", () => {
    const next = applyLatest(read, {
      items: [...range(203, 299), agent(299, "edited"), agent(300), agent(301)],
      hasEarlier: true,
      hasLater: false,
    });
    expect(next.items).toHaveLength(202);
    expect(next.items[0]).toBe(read.items[0]);
    expect(next.items.at(-3)).toMatchObject({ itemId: agent(299).itemId, text: "edited" });
    expect(next.items.slice(-2).map((item) => item.itemId)).toEqual([
      agent(300).itemId,
      agent(301).itemId,
    ]);
    expect(next).toMatchObject({ hasEarlier: true, hasLater: false });
  });

  it("keeps its end and asks for what lies between when the page no longer reaches it", () => {
    const next = applyLatest(read, { items: range(400, 500), hasEarlier: true, hasLater: false });
    expect(next.items.map((item) => item.itemId)).toEqual(read.items.map((item) => item.itemId));
    expect(next.hasLater).toBe(true);
  });

  it("only replaces what it knows while the reader is in history", () => {
    const history = { ...read, hasLater: true };
    const next = applyLatest(history, {
      items: [agent(299, "edited"), agent(300)],
      hasEarlier: true,
      hasLater: false,
    });
    expect(next.items).toHaveLength(200);
    expect(next.items.at(-1)).toMatchObject({ text: "edited" });
    expect(next.hasLater).toBe(true);
  });

  it("takes an item heard while attaching with the items before it, never straight after its end", () => {
    const waiting = applyAppended(applyAttaching(read), [agent(305, "Hel", "streaming")]);
    expect(waiting.items).toEqual(read.items);
    const next = applyLatest(waiting, {
      items: range(290, 306),
      hasEarlier: true,
      hasLater: false,
    });
    expect(next.items.slice(200).map((item) => item.itemId)).toEqual(
      range(300, 306).map((item) => item.itemId),
    );
    expect(next.hasLater).toBe(false);
    // A page read before that item came does not reach it, so more still exists later.
    const short = applyLatest(waiting, {
      items: range(290, 303),
      hasEarlier: true,
      hasLater: false,
    });
    expect(short.items).toHaveLength(203);
    expect(short.hasLater).toBe(true);
  });

  it("says more exists later when the attach's page could not be read, only if an item came", () => {
    const attaching = applyAttaching(read);
    expect(applyAttachFailed(attaching)).toBe(attaching);
    const failed = applyAttachFailed(applyAppended(attaching, [agent(305)]));
    expect(failed.items).toEqual(read.items);
    expect(failed.hasLater).toBe(true);
    const next = applyLatest(failed, {
      items: range(290, 306),
      hasEarlier: true,
      hasLater: false,
    });
    expect(next.items).toHaveLength(206);
    expect(next.hasLater).toBe(false);
  });

  it("shows the last visit's rows after a failed open, and joins nothing that came since", () => {
    const untouched = applyRevisitFailed(read, emptyWindow);
    expect(untouched.items).toEqual(read.items);
    expect(untouched.hasLater).toBe(false);
    const missed = applyRevisitFailed(read, applyAppended(emptyWindow, [agent(305)]));
    expect(missed.items).toEqual(read.items);
    expect(missed.hasLater).toBe(true);
  });

  it("stays bounded, trimming the start", () => {
    const full = applyPage(
      emptyWindow,
      { items: range(0, MAX_WINDOW_ITEMS), hasEarlier: false, hasLater: false },
      "latest",
    );
    const next = applyLatest(full, {
      items: range(MAX_WINDOW_ITEMS - 50, MAX_WINDOW_ITEMS + 50),
      hasEarlier: true,
      hasLater: false,
    });
    expect(next.items).toHaveLength(MAX_WINDOW_ITEMS);
    expect(next.items.at(-1)?.itemId).toBe(agent(MAX_WINDOW_ITEMS + 49).itemId);
    expect(next.hasEarlier).toBe(true);
  });

  it("takes the page when it holds nothing yet", () => {
    const next = applyLatest(emptyWindow, {
      items: range(0, 3),
      hasEarlier: false,
      hasLater: false,
    });
    expect(next.items).toHaveLength(3);
  });
});

describe("the delta buffer", () => {
  it("merges deltas and releases them once per frame or on demand", () => {
    const frames: (() => void)[] = [];
    const released: [string, string][][] = [];
    const arrivals: [string, number][][] = [];
    let clock = 100;
    const buffer = new DeltaBuffer(
      (deltas, arrived) => {
        released.push([...deltas]);
        arrivals.push([...arrived]);
      },
      (run) => frames.push(run),
      () => clock,
    );
    buffer.add("i1", "Hel");
    clock = 110;
    buffer.add("i1", "lo");
    buffer.add("i2", "!");
    expect(frames).toHaveLength(1);
    frames[0]?.();
    // Each item's text counts from when its first part of the frame arrived.
    expect(arrivals).toEqual([
      [
        ["i1", 100],
        ["i2", 110],
      ],
    ]);
    expect(released).toEqual([
      [
        ["i1", "Hello"],
        ["i2", "!"],
      ],
    ]);
    buffer.add("i1", " world");
    buffer.release();
    frames[1]?.();
    expect(released).toEqual([
      [
        ["i1", "Hello"],
        ["i2", "!"],
      ],
      [["i1", " world"]],
    ]);
  });
});
