import { describe, expect, it } from "vitest";

import { RowsBelow, rowsBelowChange } from "../src/features/conversation/view/rows-below";

const placed = (...rows: [string, number][]) => rows.map(([key, start]) => ({ key, start }));

describe("the change of the rows below the reader", () => {
  it("counts rows that landed below the newest row both placements share", () => {
    const was = placed(["c", 10], ["b", 50], ["a", 90]);
    const now = placed(["e", 10], ["d", 82], ["c", 154], ["b", 194]);
    expect(rowsBelowChange(was, now)).toBe(144);
  });

  it("counts rows dropped from below it as a negative change", () => {
    const was = placed(["e", 10], ["d", 82], ["c", 154], ["b", 194]);
    const now = placed(["c", 10], ["b", 50]);
    expect(rowsBelowChange(was, now)).toBe(-144);
  });

  it("changes nothing when the newest row stays or no newest row is shared", () => {
    expect(rowsBelowChange(placed(["a", 10]), placed(["a", 10], ["z", 40]))).toBe(0);
    expect(rowsBelowChange(placed(["a", 10]), placed(["x", 10]))).toBe(0);
    expect(rowsBelowChange([], placed(["x", 10]))).toBe(0);
  });
});

describe("the move the rows below the reader owe", () => {
  const list = (rows: { key: string; start: number }[], scrollOffset: number | null = 300) => ({
    measurementsCache: rows,
    scrollOffset,
    getTotalSize: () => 0,
  });

  it("moves the offset in the render and gives the view the same move once", () => {
    const below = new RowsBelow();
    below.place(list(placed(["c", 10], ["b", 50])), false);
    const landed = list(placed(["e", 10], ["d", 82], ["c", 154], ["b", 194]));
    below.place(landed, false);
    expect(landed.scrollOffset).toBe(444);
    below.place(landed, false);
    expect(landed.scrollOffset).toBe(444);
    expect(below.owed()).toBe(144);
    expect(below.owed()).toBe(0);
  });

  it("moves nothing at the live end", () => {
    const below = new RowsBelow();
    below.place(list(placed(["c", 10])), true);
    const landed = list(placed(["d", 10], ["c", 82]));
    below.place(landed, true);
    expect(landed.scrollOffset).toBe(300);
    expect(below.owed()).toBe(0);
  });
});
