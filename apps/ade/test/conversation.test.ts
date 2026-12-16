import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { DeltaBuffer } from "../src/features/conversation/model/deltas";
import {
  applyAppended,
  applyDelta,
  applyLatest,
  applyLiveEndReached,
  applyPage,
  emptyWindow,
  MAX_WINDOW_ITEMS,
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

  it("holds an item that arrives while the reader reads back until the next later page", () => {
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
    // Trimmed, the row a reader resting at the window's start read would leave under them; joined,
    // the item would land below the rows they read.
    expect(window.items).toHaveLength(MAX_WINDOW_ITEMS + 1);
    expect(window.items[0]?.itemId).toBe("i0");
    expect(window.items.at(-1)?.itemId).toBe(agent(MAX_WINDOW_ITEMS).itemId);
    expect(window.hasLater).toBe(true);
    window = applyPage(
      window,
      { items: [arrived], hasEarlier: true, hasLater: false },
      "after",
      agent(MAX_WINDOW_ITEMS).itemId,
    );
    expect(window.items.at(-1)?.itemId).toBe(arrived.itemId);
    expect(window.readBack).toBe(false);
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
    window = applyLiveEndReached(window);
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
    expect(applyLiveEndReached(window)).toBe(window);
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
    expect(applyLiveEndReached(window)).toBe(window);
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
    expect(reading.items.at(-1)?.itemId).toBe(agent(199).itemId);
    expect(reading.hasLater).toBe(true);
    expect(reading).toEqual(applyAppended(window, range(200, 210)));
    const back = applyLatest(applyLiveEndReached(window), newest);
    expect(back.items.at(-1)?.itemId).toBe(agent(209).itemId);
    expect(back.hasLater).toBe(false);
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
    expect(window.items[0]).toMatchObject({ text: "Hello", state: "streaming" });
    window = applyAppended(window, [agent(1, "Hello", "complete"), agent(2)]);
    expect(window.items.map((item) => [item.itemId, item.state])).toEqual([
      ["i1", "complete"],
      ["i2", "complete"],
    ]);
    const reading = { ...window, hasLater: true };
    expect(applyAppended(reading, [agent(3)]).items).toHaveLength(2);
    expect(applyDelta(window, "i9", "lost")).toBe(window);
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
