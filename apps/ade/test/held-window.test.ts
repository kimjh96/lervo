import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import {
  applyAppended,
  applyDelta,
  applyPage,
  type ConversationWindow,
  MAX_WINDOW_ITEMS,
  PAGE_ITEMS,
} from "../src/features/conversation/model/window";
import { heldWindow } from "../src/features/conversation/view/held-window";

function said(position: number, state: "streaming" | "completed" = "completed"): ConversationItem {
  return {
    kind: "agent_message",
    itemId: `a${String(position)}`,
    createdAtMs: position,
    state,
    text: "",
  };
}

function range(from: number, count: number): ConversationItem[] {
  return Array.from({ length: count }, (_, offset) => said(from + offset));
}

const ids = (window: ConversationWindow) => window.items.map((item) => item.itemId);

describe("the window the list holds while the reader scrolls", () => {
  const shown: ConversationWindow = {
    items: [...range(100, 99), said(199, "streaming")],
    hasEarlier: true,
    hasLater: false,
  };

  it("keeps the reply an agent streams at the live end as it was", () => {
    const current = applyDelta(shown, "a199", "The limit ");
    expect(heldWindow(shown, current)).toBe(shown);
  });

  it("keeps out an item an agent adds at the live end", () => {
    const current = applyAppended(shown, [said(200)]);
    expect(heldWindow(shown, current)).toBe(shown);
  });

  it("takes the items an earlier page adds before what it shows", () => {
    const current = applyPage(
      applyDelta(shown, "a199", "The limit "),
      { items: range(0, PAGE_ITEMS), hasEarlier: false, hasLater: false },
      "before",
    );
    const held = heldWindow(shown, current);
    expect(ids(held)).toEqual([...range(0, 200)].map((item) => item.itemId));
    expect(held.items.at(-1)).toBe(shown.items.at(-1));
    expect(held.hasEarlier).toBe(false);
    expect(heldWindow(held, current)).toBe(held);
  });

  it("keeps the newest items an earlier page past the bound drops", () => {
    const full: ConversationWindow = {
      items: range(PAGE_ITEMS, MAX_WINDOW_ITEMS),
      hasEarlier: true,
      hasLater: false,
    };
    const current = applyPage(
      full,
      { items: range(0, PAGE_ITEMS), hasEarlier: false, hasLater: false },
      "before",
    );
    const held = heldWindow(full, current);
    expect(held.items).toHaveLength(MAX_WINDOW_ITEMS + PAGE_ITEMS);
    expect(held.hasLater).toBe(false);
  });

  it("keeps the oldest items the window drops when an agent adds one past the bound", () => {
    const full: ConversationWindow = {
      items: range(0, MAX_WINDOW_ITEMS),
      hasEarlier: false,
      hasLater: false,
    };
    const current = applyAppended(full, [said(MAX_WINDOW_ITEMS)]);
    expect(heldWindow(full, current).items).toEqual(full.items);
  });

  it("shows another place in the conversation as it is", () => {
    const current: ConversationWindow = {
      items: range(1000, PAGE_ITEMS),
      hasEarlier: true,
      hasLater: false,
    };
    expect(heldWindow(shown, current)).toBe(current);
  });

  it("keeps the agent's turn open as it showed it, even as an earlier page lands", () => {
    const working = { ...shown, turnOpen: true };
    expect(heldWindow(working, { ...shown, turnOpen: false })).toBe(working);
    const current = applyPage(
      shown,
      { items: range(0, PAGE_ITEMS), hasEarlier: false, hasLater: false },
      "before",
    );
    expect(heldWindow(working, { ...current, turnOpen: false }).turnOpen).toBe(true);
  });
});
