import type { VirtualItem } from "@tanstack/react-virtual";
import { describe, expect, it } from "vitest";

import { rangeMeasuringAbove, roomAbove } from "../src/features/conversation/view/measure-above";

// Index 0 is the newest row, at the end; a higher index stands above it.
const range = { startIndex: 4, endIndex: 6, overscan: 2, count: 20 };

describe("rangeMeasuringAbove", () => {
  it("mounts the view's range alone once every row above it is measured", () => {
    expect(rangeMeasuringAbove(range, [], () => true)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  it("adds every row above the range the list has not measured", () => {
    expect(rangeMeasuringAbove(range, [3, 9, 12, 19], () => false)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 12, 19,
    ]);
  });

  it("never mounts a row below the range to measure it, where it would move the reader's line", () => {
    expect(rangeMeasuringAbove(range, [0, 1], () => false)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  it("drops a row above the range once it is measured", () => {
    expect(rangeMeasuringAbove(range, [9, 12], (index) => index === 9)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 12,
    ]);
  });
});

function row(index: number, start: number, size: number): VirtualItem {
  return { key: index, index, start, end: start + size, size, lane: 0 };
}

describe("roomAbove", () => {
  it("is 0 for the first row and for rows next to each other", () => {
    expect(roomAbove(row(4, 100, 50), undefined)).toBe(0);
    expect(roomAbove(row(4, 100, 50), row(5, 150, 30))).toBe(0);
  });

  it("is the room the rows not mounted between two rows take", () => {
    expect(roomAbove(row(4, 100, 50.5), row(9, 410.25, 30))).toBe(259.75);
  });
});
