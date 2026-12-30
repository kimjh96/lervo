import { describe, expect, it } from "vitest";

import {
  opensFrom,
  pageStep,
  standsFrom,
} from "../src/features/conversation/view/conversation-list/waiting-page";

const FAR = { rests: false, live: false, above: 40 };
const TOP = { rests: false, live: false, above: 0 };

/** A page of rows 2 to 11 before the list's first row, 12, the last `measured` of them measured. */
const page = (measured: number) => ({
  start: 2,
  behind: 12,
  heightOf: (at: number) => (at >= 12 - measured ? 100 : undefined),
});

describe("pageStep", () => {
  it("measures four rows at a time, the nearest to the list first", () => {
    expect(pageStep({ ...page(0), ...FAR })).toEqual({ kind: "measure", rows: [11, 10, 9, 8] });
    expect(pageStep({ ...page(8), ...FAR })).toEqual({ kind: "measure", rows: [3, 2] });
  });

  it("lands a measured page whole once the scroll rests", () => {
    expect(pageStep({ ...page(10), ...FAR })).toEqual({ kind: "wait" });
    expect(pageStep({ ...page(10), ...FAR, rests: true })).toEqual({ kind: "land", from: 2 });
    expect(pageStep({ ...page(10), ...TOP, rests: true })).toEqual({ kind: "land", from: 2 });
  });

  it("lands only measured rows for a reader at the top", () => {
    expect(pageStep({ ...page(0), ...TOP })).toEqual({ kind: "measure", rows: [11, 10, 9, 8] });
    expect(pageStep({ ...page(4), ...TOP })).toEqual({ kind: "land", from: 8 });
  });

  it("lands every measured row at once while fewer than eight are above the view", () => {
    expect(pageStep({ ...page(10), ...TOP })).toEqual({ kind: "land", from: 2 });
    expect(pageStep({ ...page(9), ...TOP, above: 7 })).toEqual({ kind: "land", from: 3 });
    expect(pageStep({ ...page(10), ...TOP, above: 8 })).toEqual({ kind: "wait" });
    expect(pageStep({ ...page(9), ...TOP, above: 8 })).toEqual({ kind: "measure", rows: [2] });
  });

  it("measures the rest of a page for a reader away from the top, resting or not", () => {
    const rest = { kind: "measure", rows: [4, 3, 2] };
    expect(pageStep({ ...page(7), ...FAR })).toEqual(rest);
    expect(pageStep({ ...page(7), ...FAR, rests: true })).toEqual(rest);
  });

  it("lands what is measured at the live end each time the scroll rests", () => {
    const live = { ...FAR, live: true };
    expect(pageStep({ ...page(4), ...live, rests: true })).toEqual({ kind: "land", from: 8 });
    expect(pageStep({ ...page(4), ...live })).toEqual({ kind: "measure", rows: [7, 6, 5, 4] });
    expect(pageStep({ ...page(0), ...live, rests: true })).toEqual({
      kind: "measure",
      rows: [11, 10, 9, 8],
    });
  });

  it("holds the rows above one that must be measured again", () => {
    const known = { start: 2, behind: 12, heightOf: (at: number) => (at === 9 ? undefined : 100) };
    expect(pageStep({ ...known, ...TOP })).toEqual({ kind: "land", from: 10 });
    expect(pageStep({ ...known, ...FAR })).toEqual({ kind: "measure", rows: [9] });
  });
});

const items = (...ids: string[]) => ids.map((itemId) => ({ itemId }));

describe("standsFrom", () => {
  it("keeps the list at its first row as earlier and later rows come", () => {
    expect(standsFrom(items("a", "b", "c", "d"), items("c"))).toBe(2);
  });

  it("goes on from the first row still held once the window lets go of the oldest", () => {
    expect(standsFrom(items("b", "c", "d"), items("a", "b", "c"))).toBe(0);
    expect(standsFrom(items("x", "c", "d"), items("a", "c"))).toBe(1);
  });

  it("stands nowhere in a window that holds none of its rows, as one that opens", () => {
    expect(standsFrom(items("a", "b"), items())).toBe(-1);
    expect(standsFrom(items("a", "b"), items("c"))).toBe(-1);
  });
});

describe("opensFrom", () => {
  const opened = { start: 1, count: 100, viewHeight: 500, estimate: () => 100 };

  it("begins with the rows that fill the view and those mounted past its edge", () => {
    expect(opensFrom(opened)).toBe(100 - 5 - 8);
  });

  it("begins at the first row of a window that these reach", () => {
    expect(opensFrom({ ...opened, count: 10 })).toBe(1);
    expect(opensFrom({ ...opened, estimate: () => 0 })).toBe(1);
  });
});

it("begins at the row that keeps its name, whichever ID its item has now", () => {
  const item = { kind: "user_message", createdAtMs: 1, state: "complete", text: "" } as const;
  const last = [{ ...item, itemId: "item_1", rowId: "saved:item_1" }];
  const items = [
    { ...item, itemId: "item_0" },
    { ...item, itemId: "item_1" },
    { ...item, itemId: "item_2", rowId: "saved:item_1" },
  ];
  expect(standsFrom(items, last)).toBe(2);
});
