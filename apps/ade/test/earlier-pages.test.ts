import { expect, it } from "vitest";

import { type EarlierPages, earlierPages } from "../src/features/conversation/view/earlier-pages";

const items = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, at) => ({
    kind: "user_message" as const,
    itemId: `item_${from + at}`,
    createdAtMs: from + at,
    state: "complete" as const,
    text: "",
  }));

/** The counts as a list shows one window after another. */
const counts = (...windows: (readonly [from: number, to: number])[]) =>
  countsOf(windows.map(([from, to]) => items(from, to)));

function countsOf(windows: readonly ReturnType<typeof items>[]): number[] {
  let known: EarlierPages = { shown: [], landed: 0 };
  return windows.map((shown) => {
    known = earlierPages(known, shown);
    return known.landed;
  });
}

it("counts a page that lands before the first row", () => {
  expect(counts([100, 200], [50, 200], [0, 200])).toEqual([0, 1, 2]);
});

it("does not count an item that arrives, nor the oldest that a full window drops for it", () => {
  expect(counts([0, 100], [0, 101], [1, 102], [2, 103])).toEqual([0, 0, 0, 0]);
});

it("counts a page of one agent that lands as another agent's first row leaves", () => {
  const [oldest, ...rest] = [...items(0, 1), ...items(50, 100)];
  const page = items(20, 30);
  expect(
    countsOf([
      [oldest!, ...rest],
      [...page, ...rest],
    ]),
  ).toEqual([0, 1]);
});

it("does not count a window that shares no row with the one before", () => {
  expect(counts([100, 200], [0, 50])).toEqual([0, 0]);
});

it("counts a page that lands after the window dropped items", () => {
  expect(counts([50, 150], [60, 160], [10, 160])).toEqual([0, 0, 1]);
});

it("counts no page when the first row keeps its name and its item has another ID", () => {
  const named = items(5, 8).map((item, at) => ({ ...item, rowId: `saved:item_${at}` }));
  expect(
    countsOf([items(0, 3).map((item) => ({ ...item, rowId: `saved:${item.itemId}` })), named]),
  ).toEqual([0, 0]);
});
