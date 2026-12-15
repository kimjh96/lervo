import { describe, expect, it } from "vitest";

import { roomLayout } from "../src/features/conversation/view/room-layout";

// Rows as the virtualizer places them, counted from the list's end, newest first.
const placed = (...spans: [number, number][]) => spans.map(([start, end]) => ({ start, end }));
const marks = (layout: ReturnType<typeof roomLayout>) =>
  layout.rows.map((row) => row.below["data-below"]);
const gaps = (layout: ReturnType<typeof roomLayout>) => layout.rows.map((row) => row.gap);

describe("roomLayout", () => {
  it("has no padding and no rows when none are mounted", () => {
    expect(roomLayout([], 0)).toEqual({ padding: 0, rows: [] });
  });

  it("pads the list's end with the room and the rows not mounted below, and draws every gap", () => {
    // A 300 px room, 1000 px of rows not mounted below the first, 2000 px between the next two.
    const layout = roomLayout(placed([1300, 1400], [3400, 3500], [3500, 3600]), 300);
    expect(layout.padding).toBe(1300);
    expect(gaps(layout)).toEqual([2000, 0, 0]);
    expect(marks(layout)).toEqual([1000, 3000, 3000]);
  });

  // Bora on #1687, eea7b8912: the streaming row is mounted at the list's end, so counted from the
  // end padding alone it left the reader's row nothing below it to take its growth.
  it("takes a room below zero under a streaming row out of the gap above it", () => {
    // The streaming row grew 68 px below a reader 5000 px above it.
    const layout = roomLayout(placed([-68, 400], [5400, 5500]), -68);
    expect(layout.padding).toBe(0);
    expect(gaps(layout)).toEqual([4932, 0]);
    // The reader's row has the 5000 px gap below it, so the view keeps it with no write.
    expect(marks(layout)).toEqual([0, 5000]);
  });

  it("takes from the end padding's rows first, then from the gaps from the list's end up", () => {
    // A room 150 px below zero over 100 px of rows not mounted below, then gaps of 30 and 500 px.
    const layout = roomLayout(placed([-50, 0], [30, 40], [540, 600]), -150);
    expect(layout.padding).toBe(0);
    expect(gaps(layout)).toEqual([0, 480, 0]);
    expect(marks(layout)).toEqual([100, 130, 630]);
  });

  it("draws no gap below zero when the room reaches past every row not mounted", () => {
    // The range mounted the rows below while the room stood below zero: the view writes the rest.
    const layout = roomLayout(placed([-80, 0], [20, 60]), -100);
    expect(layout.padding).toBe(0);
    expect(gaps(layout)).toEqual([0, 0]);
    expect(marks(layout)).toEqual([20, 40]);
  });
});
