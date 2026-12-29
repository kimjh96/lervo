import { expect, it } from "vitest";

import { earlierPages } from "../src/features/conversation/view/earlier-pages";

const items = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, at) => ({
    kind: "user_message" as const,
    itemId: `item_${from + at}`,
    createdAtMs: from + at,
    state: "complete" as const,
    text: "",
  }));

/** The counts as a list shows one window after another. */
function counts(...windows: (readonly [from: number, to: number])[]): number[] {
  let known = { first: undefined as string | undefined, landed: 0 };
  return windows.map(([from, to]) => {
    known = { ...earlierPages(known, items(from, to)) };
    return known.landed;
  });
}

it("counts a page that lands before the first row", () => {
  expect(counts([100, 200], [50, 200], [0, 200])).toEqual([0, 1, 2]);
});

it("does not count an item that arrives, nor the oldest that a full window drops for it", () => {
  expect(counts([0, 100], [0, 101], [1, 102], [2, 103])).toEqual([0, 0, 0, 0]);
});

it("counts a page that lands after the window dropped items", () => {
  expect(counts([50, 150], [60, 160], [10, 160])).toEqual([0, 0, 1]);
});
