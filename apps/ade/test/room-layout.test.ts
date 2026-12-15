import { describe, expect, it } from "vitest";

import { pastEndOf, roomLayout } from "../src/features/conversation/view/room-layout";

// Rows as the virtualizer places them, counted from the list's end, newest first.
const placed = (...spans: [number, number][]) => spans.map(([start, end]) => ({ start, end }));
const gaps = (layout: ReturnType<typeof roomLayout>) => layout.rows.map((row) => row.gap);

describe("roomLayout", () => {
  it("has no padding, nothing past the end, and no rows when none are mounted", () => {
    expect(roomLayout([])).toEqual({
      list: { "data-past-end": 0, style: { "--room-end": "0px" } },
      rows: [],
    });
  });

  it("pads the list's end up to the first row and draws every gap", () => {
    // A room and the rows not mounted below the first, 1300 px, then 2000 px between the next two.
    const layout = roomLayout(placed([1300, 1400], [3400, 3500], [3500, 3600]));
    expect(layout.list).toEqual({ "data-past-end": 0, style: { "--room-end": "1300px" } });
    expect(gaps(layout)).toEqual([2000, 0, 0]);
  });

  // Bora on #1687, eea7b8912: the streaming row is mounted at the list's end, so a room below zero
  // under it had no padding to shorten. pli_bd3de1ae: shortening the gaps above it instead ran out
  // as a page landed near the end, and the rest was written over the reader's scroll.
  it("draws a room below zero past the list's end and keeps every gap whole", () => {
    // The streaming row grew 68 px below a reader 5000 px above it.
    const layout = roomLayout(placed([-68, 400], [5400, 5500]));
    expect(layout.list).toEqual({
      "data-past-end": 68,
      style: { "--room-end": "0px", translate: "0 68px" },
    });
    expect(gaps(layout)).toEqual([5000, 0]);
  });

  it("draws a room past every row not mounted below without a floor", () => {
    const layout = roomLayout(placed([-15697, -15000], [-14980, -14900]));
    expect(layout.list.style).toEqual({ "--room-end": "0px", translate: "0 15697px" });
    expect(gaps(layout)).toEqual([20, 0]);
  });
});

describe("pastEndOf", () => {
  it("reads how far the list draws past its end, and zero with no list", () => {
    const list = { getAttribute: (name: string) => (name === "data-past-end" ? "68" : null) };
    expect(pastEndOf(list as unknown as Element)).toBe(68);
    expect(pastEndOf(null)).toBe(0);
  });
});
