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
    expect(heldWindow(shown, current, "moving")).toBe(shown);
  });

  it("keeps out an item an agent adds at the live end", () => {
    const current = applyAppended(shown, [said(200)]);
    expect(heldWindow(shown, current, "moving")).toBe(shown);
  });

  it("takes the items an earlier page adds before what it shows", () => {
    const current = applyPage(
      applyDelta(shown, "a199", "The limit "),
      { items: range(0, PAGE_ITEMS), hasEarlier: false, hasLater: false },
      "before",
    );
    const held = heldWindow(shown, current, "moving");
    expect(ids(held)).toEqual([...range(0, 200)].map((item) => item.itemId));
    expect(held.items.at(-1)).toBe(shown.items.at(-1));
    expect(held.hasEarlier).toBe(false);
    expect(heldWindow(held, current, "moving")).toBe(held);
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
    const held = heldWindow(full, current, "moving");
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
    expect(heldWindow(full, current, "moving").items).toEqual(full.items);
  });

  it("shows another place in the conversation as it is", () => {
    const current: ConversationWindow = {
      items: range(1000, PAGE_ITEMS),
      hasEarlier: true,
      hasLater: false,
    };
    expect(heldWindow(shown, current, "moving")).toBe(current);
  });

  it("keeps the agent's turn open as it showed it, even as an earlier page lands", () => {
    const working = { ...shown, turnOpen: true };
    expect(heldWindow(working, { ...shown, turnOpen: false }, "moving")).toBe(working);
    const current = applyPage(
      shown,
      { items: range(0, PAGE_ITEMS), hasEarlier: false, hasLater: false },
      "before",
    );
    expect(heldWindow(working, { ...current, turnOpen: false }, "moving").turnOpen).toBe(true);
  });

  it("keeps what an agent does at the live end out while the reader rests away from it", () => {
    const current = applyAppended(applyDelta(shown, "a199", "The limit "), [said(200)]);
    expect(heldWindow(shown, current, "resting")).toBe(shown);
  });

  it("lands the newest page an earlier one dropped once the reader rests", () => {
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
    const held = heldWindow(full, current, "moving");
    expect(heldWindow(held, current, "resting")).toBe(current);
  });

  it("lands the later page the reader scrolls into once they rest", () => {
    const early: ConversationWindow = {
      items: range(0, MAX_WINDOW_ITEMS),
      hasEarlier: false,
      hasLater: true,
    };
    const current = applyPage(
      early,
      { items: range(MAX_WINDOW_ITEMS, PAGE_ITEMS), hasEarlier: true, hasLater: false },
      "after",
    );
    const held = heldWindow(early, current, "moving");
    expect(held.items).toEqual(early.items);
    expect(held.hasLater).toBe(true);
    expect(heldWindow(held, current, "resting")).toBe(current);
  });
});
