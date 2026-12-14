import { describe, expect, it } from "vitest";

import { keptRoom } from "../src/features/conversation/view/kept-room";

/** Rows by their edges' distances from the list's end, oldest first as the list holds them. */
function rows(
  ...edges: [Element, number, number][]
): Map<Element, { top: number; bottom: number }> {
  return new Map(edges.map(([row, top, bottom]) => [row, { top, bottom }]));
}

describe("the room under a window that ends before the live end (pli_39f42f88)", () => {
  const newest = {} as Element;
  const below = {} as Element;
  const reader = {} as Element;
  const above = {} as Element;
  // The view's top stands 500 px from the list's end: `below` shows, `reader` is read.
  const before = rows([above, 900, 700], [reader, 700, 400], [below, 400, 100], [newest, 100, 0]);

  it("takes back what a row below the reader grew", () => {
    const now = rows([above, 931, 731], [reader, 731, 431], [below, 431, 100], [newest, 100, 0]);
    expect(keptRoom({ room: 200, view: 500, before, now })).toBe(169);
  });

  it("gives back what a row below the reader gave up", () => {
    const now = rows([above, 800, 600], [reader, 600, 300], [below, 300, 0]);
    expect(keptRoom({ room: 200, view: 500, before, now })).toBe(300);
  });

  it("keeps the room as it was when only rows above the reader changed", () => {
    const now = rows([above, 1500, 700], [reader, 700, 400], [below, 400, 100], [newest, 100, 0]);
    expect(keptRoom({ room: 200, view: 500, before, now })).toBe(200);
  });

  it("stops at no room when the change below is more than the room holds", () => {
    const now = rows([reader, 1200, 900], [below, 900, 600], [newest, 600, 0]);
    expect(keptRoom({ room: 200, view: 500, before, now })).toBe(0);
  });

  it("reads the next row down when the reader's row no longer shows", () => {
    const now = rows([above, 950, 450], [below, 450, 100], [newest, 100, 0]);
    expect(keptRoom({ room: 200, view: 500, before, now })).toBe(150);
  });

  it("keeps the room before any row was read", () => {
    const now = rows([reader, 600, 300], [newest, 300, 0]);
    expect(keptRoom({ room: 200, view: 500, before: new Map(), now })).toBe(200);
  });
});
