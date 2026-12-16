import { describe, expect, it } from "vitest";

import { keepsReader, landedBelow } from "../src/features/conversation/view/reader-place";

/** A view 400 px tall, standing 1,000 px above the list's end. */
const OFFSET = 1_000;
const VIEW = 400;

describe("keepsReader", () => {
  it("adjusts for a row that reaches below the view, so it grows below the reader", () => {
    expect(keepsReader({ start: 900, end: 1_100 }, OFFSET, VIEW, false)).toBe(true);
    expect(keepsReader({ start: 0, end: 80 }, OFFSET, VIEW, false)).toBe(true);
  });

  it("adjusts for a row inside the view, so it keeps its top as a line opens", () => {
    expect(keepsReader({ start: 1_100, end: 1_300 }, OFFSET, VIEW, false)).toBe(true);
    expect(keepsReader({ start: 1_200, end: 1_400 }, OFFSET, VIEW, false)).toBe(true);
  });

  it("keeps the bottom of a row that reaches above the view, and every row above it", () => {
    expect(keepsReader({ start: 1_300, end: 1_500 }, OFFSET, VIEW, false)).toBe(false);
    expect(keepsReader({ start: 1_600, end: 1_700 }, OFFSET, VIEW, false)).toBe(false);
  });

  it("adjusts nothing at the end, so a growing reply stays at the end", () => {
    expect(keepsReader({ start: 0, end: 80 }, 0, VIEW, false)).toBe(false);
    expect(keepsReader({ start: 0, end: 80 }, 1, VIEW, false)).toBe(false);
    expect(keepsReader({ start: 0, end: 80 }, 2, VIEW, false)).toBe(true);
  });

  it("keeps the top of a row the reader pressed a line in, at the end and above the view", () => {
    expect(keepsReader({ start: 0, end: 80 }, 0, VIEW, true)).toBe(true);
    expect(keepsReader({ start: 1_300, end: 1_500 }, OFFSET, VIEW, true)).toBe(true);
  });
});

describe("landedBelow", () => {
  const items = ["a", "b", "c", "d"].map((itemId) => ({ itemId }));

  it("counts the items after the newest one when the reader left the end", () => {
    expect(landedBelow(items, "b")).toBe(2);
    expect(landedBelow(items, "d")).toBe(0);
  });

  it("counts none while the reader is at the end or the item left the window", () => {
    expect(landedBelow(items, null)).toBe(0);
    expect(landedBelow(items, "z")).toBe(0);
  });
});
