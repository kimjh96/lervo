import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import type { ConversationWindow } from "../src/features/conversation/model/window";
import {
  type Held,
  heldWindow,
  holdChanges,
  holdsRow,
} from "../src/features/conversation/view/held-window";

function agent(position: number, text = `item ${position}`): ConversationItem {
  return {
    kind: "agent_message",
    itemId: `i${position}`,
    createdAtMs: position,
    state: "complete",
    text,
  };
}

const window = (
  items: readonly ConversationItem[],
  flags: Partial<ConversationWindow> = {},
): ConversationWindow => ({ items, hasEarlier: true, hasLater: false, ...flags });

const holding = (shown: ConversationWindow, owed: readonly ConversationItem[] = []): Held => ({
  window: shown,
  owed,
});

describe("heldWindow", () => {
  const shown = window([agent(5), agent(6), agent(7, "a reply")]);

  it("holds the items the agent adds at the live end, and shows each item it shows as it is", () => {
    const current = window([agent(5), agent(6), agent(7, "a reply grown"), agent(8)]);
    const held = heldWindow(holding(shown), current).window.items;
    expect(held.map((item) => item.itemId)).toEqual(["i5", "i6", "i7"]);
    expect(held[0]).toBe(current.items[0]);
    expect(held[2]).toBe(current.items[2]);
  });

  it("stays the array it held while nothing it shows changes", () => {
    const current = window([...shown.items, agent(8)]);
    expect(heldWindow(holding(shown), current).window.items).toBe(shown.items);
  });

  it("takes the earlier items a page adds above the items it shows, with the page's flags", () => {
    const current = window([agent(3), agent(4), agent(5), agent(6), agent(7, "a reply grown")], {
      hasEarlier: false,
      readBack: true,
    });
    const held = heldWindow(holding(shown), current).window;
    expect(held.items.map((item) => item.itemId)).toEqual(["i3", "i4", "i5", "i6", "i7"]);
    expect(held.items.at(-1)).toBe(current.items.at(-1));
    expect(held.hasEarlier).toBe(false);
    expect(held.readBack).toBe(true);
  });

  it("keeps the items the window dropped from its start while it holds", () => {
    const current = window([agent(6), shown.items[2] as ConversationItem, agent(8)]);
    const held = heldWindow(holding(shown), current).window.items;
    expect(held.map((item) => item.itemId)).toEqual(["i5", "i6", "i7"]);
    expect(held[0]).toBe(shown.items[0]);
  });

  it("shows another place in the conversation as it is, as after a jump", () => {
    const current = window([agent(40), agent(41)]);
    expect(heldWindow(holding(shown), current)).toEqual({ window: current, owed: [] });
  });

  it("tells a gap after the items it shows, and holds the later page that fills it", () => {
    const reconnected = window([agent(5), agent(6), agent(7, "a reply grown")], { hasLater: true });
    const held = heldWindow(holding(shown), reconnected);
    expect(held.window.items).toEqual(reconnected.items);
    expect(held.window.hasLater).toBe(true);
    const filled = window([...reconnected.items, agent(8)]);
    const after = heldWindow(held, filled).window;
    expect(after.items).toBe(held.window.items);
    expect(after.hasLater).toBe(false);
  });

  it("follows the newest items an earlier page drops, and owes them below its end", () => {
    // An earlier page past the bound drops the newest items, which stood below the reader.
    const read = window([agent(3), agent(4), agent(5)], { hasLater: true, readBack: true });
    const held = heldWindow(holding(shown), read);
    expect(held.window.items.map((item) => item.itemId)).toEqual(["i3", "i4", "i5"]);
    expect(held.owed).toEqual([shown.items[1], shown.items[2]]);
    // Another drops more; the rows dropped first stay owed after them.
    const again = heldWindow(held, window([agent(2), agent(3), agent(4)], { hasLater: true }));
    expect(again.owed.map((item) => item.itemId)).toEqual(["i5", "i6", "i7"]);
  });

  it("takes back the rows it owes as a later page lands them, and holds what arrived live", () => {
    const owing = holding(window([agent(3), agent(4)], { hasLater: true }), [
      agent(5),
      agent(6),
      agent(7, "a reply"),
    ]);
    const page = window([agent(3), agent(4), agent(5), agent(6, "a change")], { hasLater: true });
    const landed = heldWindow(owing, page);
    expect(landed.window.items).toEqual(page.items);
    expect(landed.window.items[3]).toBe(page.items[3]);
    expect(landed.owed.map((item) => item.itemId)).toEqual(["i7"]);
    // The last row it owes comes with an item that arrived live, which waits.
    const end = window([...page.items, agent(7, "a reply grown"), agent(8)]);
    const settled = heldWindow(landed, end);
    expect(settled.window.items.map((item) => item.itemId)).toEqual(["i3", "i4", "i5", "i6", "i7"]);
    expect(settled.window.items[4]).toBe(end.items[4]);
    expect(settled.owed).toEqual([]);
  });

  it("stays the same while nothing it owes lands", () => {
    const owing = holding(window([agent(3), agent(4)], { hasLater: true }), [agent(5)]);
    const same = heldWindow(owing, window([...owing.window.items], { hasLater: true }));
    expect(same.window.items).toBe(owing.window.items);
    expect(same.owed).toBe(owing.owed);
  });
});

describe("holdsRow", () => {
  // The view's bottom stands 1000 px from the list's end and the view is 600 px tall, so the
  // reader reads 1300 px from the end.
  it("holds a row whose bottom stands below the middle of the view", () => {
    expect(holdsRow({ holding: true, offset: 1000, view: 600 }, 1299)).toBe(true);
    expect(holdsRow({ holding: true, offset: 1000, view: 600 }, 200)).toBe(true);
  });

  it("lets a row above the middle of the view grow, and every row once the list holds nothing", () => {
    expect(holdsRow({ holding: true, offset: 1000, view: 600 }, 1300)).toBe(false);
    expect(holdsRow({ holding: false, offset: 1000, view: 600 }, 200)).toBe(false);
  });
});

describe("holdChanges", () => {
  const judged = { holding: true, offset: 1000, view: 600 };
  const unheld = { ...judged, holding: false };

  it("changes when a scroll moves the reader's middle across a row's bottom", () => {
    // The reader's middle moves from 1300 px to 1296 px, under the bottom at 1298 px.
    expect(holdChanges(judged, [200, 1298, 1500], { ...judged, offset: 996 })).toBe(true);
    expect(holdChanges(judged, [200, 1298, 1500], { ...judged, offset: 1004 })).toBe(false);
  });

  it("changes when the view's height moves the middle across a row's bottom", () => {
    expect(holdChanges(judged, [1350], { ...judged, view: 720 })).toBe(true);
  });

  it("never changes while the list holds nothing, nor when no row's bottom lies between", () => {
    expect(holdChanges(unheld, [1298], { ...unheld, offset: 900 })).toBe(false);
    expect(holdChanges(judged, [200, 1500], { ...judged, offset: 900 })).toBe(false);
  });
});
