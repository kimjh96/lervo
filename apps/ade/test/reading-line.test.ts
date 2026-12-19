import { describe, expect, it } from "vitest";

import { movesWithRow } from "../src/features/conversation/view/reading-line";

// Offsets count from the end; the dock covers the first 20 px of the view, as in the layout scenes.
const DOCK = 20;

describe("movesWithRow", () => {
  it("moves the scroll with a row under the dock that spans the reader's line", () => {
    // The row's edge stood 0.28 px above the view's bottom edge and moved the rows in view 2 to
    // 12.6 px a frame as it grew (pli_750bd8c7).
    expect(movesWithRow(3707.05, 3706.77, DOCK)).toBe(true);
  });

  it("moves the scroll with the newest row once the end room has left the view", () => {
    expect(movesWithRow(20, 20, DOCK)).toBe(true);
  });

  it("moves the scroll with a row wholly below the view", () => {
    expect(movesWithRow(2592, 3707, DOCK)).toBe(true);
  });

  it("keeps the scroll for a row that starts above the reader's line", () => {
    expect(movesWithRow(3744, 3706.77, DOCK)).toBe(false);
  });

  it("keeps the scroll while the view follows the end, so the newest row grows into view", () => {
    expect(movesWithRow(20, 0, DOCK)).toBe(false);
    expect(movesWithRow(20, 4, DOCK)).toBe(false);
  });

  it("keeps the scroll while the end room is still in the view, so the reader can return", () => {
    // A reader 15 px above the end moved 37 px further with each streamed line when the scroll
    // moved with the newest row (CI at 00a01c4f4, pli_750bd8c7).
    expect(movesWithRow(20, 4.5, DOCK)).toBe(false);
    expect(movesWithRow(20, 15, DOCK)).toBe(false);
    expect(movesWithRow(20, 19.9, DOCK)).toBe(false);
  });

  it("keeps the reader's line at the view's edge when there is no dock", () => {
    expect(movesWithRow(0, 2, 0)).toBe(false);
    expect(movesWithRow(0, 8, 0)).toBe(true);
    expect(movesWithRow(8.5, 8, 0)).toBe(false);
  });
});
