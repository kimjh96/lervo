import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { grownEdges } from "../src/features/conversation/model/grown-edges";
import { itemsOver } from "../src/features/conversation/model/items-over";
import { landedBelow } from "../src/features/conversation/view/landed-below";

function agent(position: number): ConversationItem {
  return {
    kind: "agent_message",
    itemId: `i${position}`,
    createdAtMs: position,
    state: "complete",
    text: `item ${position}`,
  };
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => agent(from + index));

describe("landedBelow", () => {
  it("counts the items after the newest one when the reader left the end", () => {
    expect(landedBelow(range(0, 4), "i1")).toBe(2);
    expect(landedBelow(range(0, 4), "i3")).toBe(0);
  });

  it("counts none while the reader is at the end or the item left the window", () => {
    expect(landedBelow(range(0, 4), null)).toBe(0);
    expect(landedBelow(range(0, 4), "i9")).toBe(0);
  });
});

describe("grownEdges", () => {
  it("tells the edge a page lands at, and not the edge the window drops items from", () => {
    expect(grownEdges([], range(0, 3))).toEqual({ earlier: true, later: true });
    // A window that drops its newest items grows at its start only.
    expect(grownEdges(range(10, 20), range(5, 15))).toEqual({ earlier: true, later: false });
    // A later page drops the oldest: it grows at its end only.
    expect(grownEdges(range(10, 20), range(15, 25))).toEqual({ earlier: false, later: true });
    expect(grownEdges(range(10, 20), range(12, 18))).toEqual({ earlier: false, later: false });
  });
});

describe("itemsOver", () => {
  it("keeps an item over while the window holds it, after the item that ended it drops", () => {
    const window = range(0, 4);
    const over = itemsOver(window, new Set(["i1", "i9"]));
    expect([...over].sort()).toEqual(["i1"]);
    expect(itemsOver(window, new Set()).size).toBe(0);
  });
});
