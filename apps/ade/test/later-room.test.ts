import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { grownEdges } from "../src/features/conversation/model/grown-edges";
import { itemsOver } from "../src/features/conversation/model/items-over";
import { laterRoom } from "../src/features/conversation/view/later-room";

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

describe("laterRoom", () => {
  it("keeps each owed row's measured height, or its estimate when never measured", () => {
    const measured = new Map([
      ["i5", 120.5],
      ["i6", 40],
    ]);
    const room = laterRoom(range(5, 8), (item) => measured.get(item.itemId) ?? 72);
    expect(room).toBe(120.5 + 40 + 72);
    expect(laterRoom([], () => 72)).toBe(0);
  });
});

describe("grownEdges", () => {
  it("tells the edge a page lands at, and not the edge the window drops items from", () => {
    expect(grownEdges([], range(0, 3))).toEqual({ earlier: true, later: true });
    // An earlier page past the bound drops the newest items: it grows at its start only.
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
