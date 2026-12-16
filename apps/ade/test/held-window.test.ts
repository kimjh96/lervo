import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import type { ConversationWindow } from "../src/features/conversation/model/window";
import { heldWindow } from "../src/features/conversation/view/held-window";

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

  it("holds the reply the agent streams and the items it adds at the live end", () => {
    const current = window([agent(5), agent(6), agent(7, "a reply grown"), agent(8)]);
    expect(heldWindow(shown, current).items).toBe(shown.items);
  });

  it("takes the earlier items a page adds above the items it shows, with the page's flags", () => {
    const current = window([agent(3), agent(4), agent(5), agent(6), agent(7, "a reply grown")], {
      hasEarlier: false,
      readBack: true,
    });
    const held = heldWindow(shown, current);
    expect(held.items.map((item) => item.itemId)).toEqual(["i3", "i4", "i5", "i6", "i7"]);
    expect(held.items.at(-1)).toBe(shown.items.at(-1));
    expect(held.hasEarlier).toBe(false);
    expect(held.readBack).toBe(true);
  });

  it("keeps the items the window dropped from its start while it holds", () => {
    const current = window([agent(6), agent(7), agent(8)]);
    expect(heldWindow(shown, current).items).toBe(shown.items);
  });

  it("shows another place in the conversation as it is, as after a jump", () => {
    const current = window([agent(40), agent(41)]);
    expect(heldWindow(shown, current)).toBe(current);
  });

  it("tells a gap after the items it shows, and holds the later page that fills it", () => {
    const reconnected = window([agent(5), agent(6), agent(7, "a reply grown")], { hasLater: true });
    const held = heldWindow(shown, reconnected);
    expect(held.items).toBe(shown.items);
    expect(held.hasLater).toBe(true);
    const filled = window([agent(5), agent(6), agent(7), agent(8)]);
    const after = heldWindow(held, filled);
    expect(after.items).toBe(shown.items);
    expect(after.hasLater).toBe(false);
  });
});
