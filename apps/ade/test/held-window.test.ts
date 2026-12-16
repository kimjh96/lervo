import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import type { ConversationWindow } from "../src/features/conversation/model/window";
import { heldWindow, holdsRow } from "../src/features/conversation/view/held-window";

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

describe("heldWindow", () => {
  const shown = window([agent(5), agent(6), agent(7, "a reply")]);

  it("holds the items the agent adds at the live end, and shows each item it shows as it is", () => {
    const current = window([agent(5), agent(6), agent(7, "a reply grown"), agent(8)]);
    const { window: held, dropped } = heldWindow(shown, current);
    expect(held.items.map((item) => item.itemId)).toEqual(["i5", "i6", "i7"]);
    expect(held.items[0]).toBe(current.items[0]);
    expect(held.items[2]).toBe(current.items[2]);
    expect(dropped).toBe(false);
  });

  it("stays the array it held while nothing it shows changes", () => {
    const current = window([...shown.items, agent(8)]);
    expect(heldWindow(shown, current).window.items).toBe(shown.items);
  });

  it("takes the earlier items a page adds above the items it shows, with the page's flags", () => {
    const current = window([agent(3), agent(4), agent(5), agent(6), agent(7, "a reply grown")], {
      hasEarlier: false,
      readBack: true,
    });
    const { window: held, dropped } = heldWindow(shown, current);
    expect(held.items.map((item) => item.itemId)).toEqual(["i3", "i4", "i5", "i6", "i7"]);
    expect(held.items.at(-1)).toBe(current.items.at(-1));
    expect(held.hasEarlier).toBe(false);
    expect(held.readBack).toBe(true);
    expect(dropped).toBe(false);
  });

  it("keeps the items the window dropped from its start while it holds, and tells it dropped them", () => {
    const current = window([agent(6), shown.items[2] as ConversationItem, agent(8)]);
    const { window: held, dropped } = heldWindow(shown, current);
    expect(held.items.map((item) => item.itemId)).toEqual(["i5", "i6", "i7"]);
    expect(held.items[0]).toBe(shown.items[0]);
    expect(dropped).toBe(true);
  });

  it("shows another place in the conversation as it is, as after a jump", () => {
    const current = window([agent(40), agent(41)]);
    expect(heldWindow(shown, current)).toEqual({ window: current, dropped: false });
    expect(heldWindow(shown, current).window).toBe(current);
  });

  it("tells a gap after the items it shows, and holds the later page that fills it", () => {
    const reconnected = window([agent(5), agent(6), agent(7, "a reply grown")], { hasLater: true });
    const { window: held } = heldWindow(shown, reconnected);
    expect(held.items).toEqual(reconnected.items);
    expect(held.hasLater).toBe(true);
    const filled = window([...reconnected.items, agent(8)]);
    const { window: after } = heldWindow(held, filled);
    expect(after.items).toBe(held.items);
    expect(after.hasLater).toBe(false);
  });
});

describe("holdsRow", () => {
  // The view's bottom stands 1000 px from the list's end and the view is 600 px tall, so the
  // reader reads 1300 px from the end.
  it("holds a row whose bottom stands below the middle of the view", () => {
    expect(holdsRow(true, 1299, 1000, 600)).toBe(true);
    expect(holdsRow(true, 200, 1000, 600)).toBe(true);
  });

  it("lets a row above the middle of the view grow, and every row once the list holds nothing", () => {
    expect(holdsRow(true, 1300, 1000, 600)).toBe(false);
    expect(holdsRow(false, 200, 1000, 600)).toBe(false);
  });
});
