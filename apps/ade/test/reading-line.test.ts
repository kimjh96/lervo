import { describe, expect, it } from "vitest";

import { movesWithRow } from "../src/features/conversation/view/reading-line";

// Offsets count from the end; the dock covers the first 20 px of the view, as in the layout scenes.
const DOCK = 20;

describe("movesWithRow", () => {
  it("moves the scroll with a row under the dock that spans the reader's line", () => {
    // The newest reply grew 36.64 px while the reader stood 8.69 px above the end (pli_750bd8c7).
    expect(movesWithRow(20, 8.69, DOCK)).toBe(true);
  });

  it("moves the scroll with a row whose edge stands just above the view's bottom edge", () => {
    expect(movesWithRow(3707.05, 3706.77, DOCK)).toBe(true);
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
    expect(movesWithRow(20, 4.5, DOCK)).toBe(true);
  });
});
