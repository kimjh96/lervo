import { describe, expect, it } from "vitest";

import { placedFrom, rowsToMeasure } from "../src/features/conversation/model/row-placement";

const items = (...ids: string[]) => ids.map((itemId) => ({ itemId }));
const measuredOnly =
  (...ids: string[]) =>
  (itemId: string) =>
    ids.includes(itemId);

describe("placedFrom", () => {
  it("places the first window only once every item is measured", () => {
    const shown = items("a", "b", "c");
    expect(placedFrom(shown, new Set(), measuredOnly("a", "b"))).toBe(3);
    expect(placedFrom(shown, new Set(), measuredOnly("a", "b", "c"))).toBe(0);
  });

  it("holds an earlier page above the placed rows until all of it is measured", () => {
    const shown = items("x", "y", "a", "b");
    const placed = new Set(["a", "b"]);
    expect(placedFrom(shown, placed, measuredOnly("y"))).toBe(2);
    expect(placedFrom(shown, placed, measuredOnly("x", "y"))).toBe(0);
  });

  it("places items after a placed item at once, measured or not", () => {
    const shown = items("a", "b", "c", "d");
    expect(placedFrom(shown, new Set(["a", "b"]), measuredOnly())).toBe(0);
  });

  it("keeps placing what remains when the window drops its first items", () => {
    const shown = items("c", "d");
    expect(placedFrom(shown, new Set(["a", "b", "c"]), measuredOnly())).toBe(0);
  });

  it("measures a window that shares nothing with the placed rows before placing it", () => {
    const shown = items("p", "q");
    expect(placedFrom(shown, new Set(["a", "b"]), measuredOnly("p"))).toBe(2);
  });
});

describe("rowsToMeasure", () => {
  it("measures every waiting item when nothing is placed", () => {
    const shown = items("a", "b", "c");
    expect(rowsToMeasure(shown, 3, measuredOnly("b"), 1)).toEqual(items("a", "c"));
  });

  it("measures a batch nearest the placed rows when rows are placed", () => {
    const shown = items("w", "x", "y", "a");
    expect(rowsToMeasure(shown, 3, measuredOnly("y"), 1)).toEqual(items("x"));
    expect(rowsToMeasure(shown, 0, measuredOnly(), 1)).toEqual([]);
  });
});
