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
import { heldWindow, releasesWhileScrolling } from "../src/features/conversation/view/held-window";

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
      said(100).itemId,
    );
    const held = heldWindow(shown, current);
    expect(ids(held)).toEqual([...range(0, 200)].map((item) => item.itemId));
    expect(held.items.at(-1)).toBe(shown.items.at(-1));
    expect(held.hasEarlier).toBe(false);
    expect(heldWindow(held, current)).toBe(held);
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
      said(100).itemId,
    );
    expect(heldWindow(working, { ...current, turnOpen: false }).turnOpen).toBe(true);
  });

  it("drops the newest page into its room as an earlier page passes the bound", () => {
    const full: ConversationWindow = {
      items: range(PAGE_ITEMS, MAX_WINDOW_ITEMS),
      hasEarlier: true,
      hasLater: false,
    };
    const current = applyPage(
      full,
      { items: range(0, PAGE_ITEMS), hasEarlier: false, hasLater: false },
      "before",
      said(PAGE_ITEMS).itemId,
    );
    expect(current.hasLater).toBe(true);
    expect(heldWindow(full, current)).toBe(current);
  });

  it("lands the later page the reader scrolls into while they scroll", () => {
    const early: ConversationWindow = {
      items: range(0, MAX_WINDOW_ITEMS),
      hasEarlier: false,
      hasLater: true,
    };
    const current = applyPage(
      early,
      { items: range(MAX_WINDOW_ITEMS, PAGE_ITEMS), hasEarlier: true, hasLater: false },
      "after",
      said(MAX_WINDOW_ITEMS - 1).itemId,
    );
    expect(heldWindow(early, current)).toBe(current);
  });

  it("keeps out what the agent did at the live end while later pages bring the reader back", () => {
    const start = { ...shown, turnOpen: true };
    const away: ConversationWindow & { turnOpen: boolean } = {
      items: range(0, PAGE_ITEMS),
      hasEarlier: false,
      hasLater: true,
      turnOpen: false,
    };
    expect(heldWindow(start, away, start)).toBe(away);
    const back = {
      ...applyAppended(applyDelta(shown, "a199", "The limit "), range(200, 5)),
      turnOpen: false,
    };
    const held = heldWindow(away, { ...back, hasLater: true }, start);
    expect(ids(held)).toEqual(ids(shown));
    expect(held.items.at(-1)).toBe(shown.items.at(-1));
    expect(held.hasLater).toBe(false);
    expect(held.turnOpen).toBe(true);
    expect(heldWindow(held, back, start)).toBe(held);
  });

  it("takes everything a later page brings when the scroll started away from the live end", () => {
    const early: ConversationWindow = {
      items: range(0, PAGE_ITEMS),
      hasEarlier: false,
      hasLater: true,
    };
    const current: ConversationWindow = {
      items: range(0, 2 * PAGE_ITEMS),
      hasEarlier: false,
      hasLater: false,
    };
    expect(heldWindow(early, current, early)).toBe(current);
  });
});

describe("when the reader's scroll lets go of what the list holds", () => {
  const atEnd: ConversationWindow = { items: range(100, 100), hasEarlier: true, hasLater: false };
  const beforeEnd: ConversationWindow = { ...atEnd, hasLater: true };
  const near = { atLiveEnd: false, withinReach: true };

  it("lets go at the live end, where the list follows what the agent adds", () => {
    expect(releasesWhileScrolling({ atLiveEnd: true, withinReach: true }, atEnd)).toBe(true);
  });

  it("lets go within reach of a window with later pages, whose room takes what lands", () => {
    expect(releasesWhileScrolling(near, beforeEnd)).toBe(true);
  });

  it("holds within reach of a window that ends at the live end, which has no room", () => {
    expect(releasesWhileScrolling(near, atEnd)).toBe(false);
  });

  it("holds out of reach of the list's end", () => {
    expect(releasesWhileScrolling({ atLiveEnd: false, withinReach: false }, beforeEnd)).toBe(false);
  });
});
