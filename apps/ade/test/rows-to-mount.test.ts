import { describe, expect, it } from "vitest";

import {
  drawnFor,
  firstInFlow,
  opensItsSpace,
  rowLies,
  withRowsToMeasure,
  withRowsTold,
} from "../src/features/conversation/view/conversation-list/rows-to-mount";

const range = { startIndex: 6, endIndex: 7, overscan: 1, count: 10 };
const only =
  (...named: number[]) =>
  (index: number) =>
    named.includes(index);

describe("withRowsToMeasure", () => {
  it("mounts only the rows around the view when no row above is to be measured", () => {
    expect(withRowsToMeasure(range, only())).toEqual([5, 6, 7, 8]);
  });

  it("mounts the rows to measure, and none of those between", () => {
    expect(withRowsToMeasure(range, only(1, 3))).toEqual([1, 3, 5, 6, 7, 8]);
  });

  it("leaves rows below the view alone", () => {
    expect(withRowsToMeasure(range, only(9))).toEqual([5, 6, 7, 8]);
  });
});

describe("withRowsTold", () => {
  it("mounts the rows of the place told beside the others, each once and in order", () => {
    expect(withRowsTold([1, 5, 6], { first: 0, last: 2 })).toEqual([0, 1, 2, 5, 6]);
    expect(withRowsTold([5, 6, 7], { first: 7, last: 9 })).toEqual([5, 6, 7, 8, 9]);
    expect(withRowsTold([5, 6], null)).toEqual([5, 6]);
  });
});

describe("rowLies", () => {
  const view = { startIndex: 6, endIndex: 7 };

  it("lays the rows only the place told shows apart, above the view or below it", () => {
    expect(rowLies(2, view, 1, { first: 1, last: 3 })).toBe("apart");
    expect(rowLies(9, view, 1, { first: 8, last: 9 })).toBe("apart");
  });

  it("keeps a row of both places in the flow", () => {
    expect(rowLies(5, view, 1, { first: 3, last: 5 })).toBe("flow");
    expect(rowLies(8, view, 1, { first: 8, last: 9 })).toBe("flow");
  });

  it("lays every other row before the flow aside", () => {
    expect(rowLies(4, view, 1, null)).toBe("aside");
    expect(rowLies(4, view, 1, { first: 1, last: 3 })).toBe("aside");
    expect(rowLies(4, null, 1, null)).toBe("flow");
  });
});

describe("firstInFlow", () => {
  it("is the first row the overscan reaches, and never before the list's first", () => {
    expect(firstInFlow({ startIndex: 6 }, 1)).toBe(5);
    expect(firstInFlow({ startIndex: 3 }, 8)).toBe(0);
  });

  it("is the list's first row before the view is known", () => {
    expect(firstInFlow(null, 8)).toBe(0);
  });
});

describe("drawnFor", () => {
  /** Rows of 10 px each, moved by `by`. */
  const rows = (first: number, last: number, by = 0) =>
    Array.from({ length: last - first + 1 }, (_, at) => ({
      key: `row-${first + at}`,
      start: (first + at) * 10 + by,
    }));
  const drawn = {
    view: { startIndex: 6, endIndex: 7 },
    starts: new Map(rows(4, 9).map(({ key, start }) => [key, start])),
  };

  it("lets the rows drawn stand for a view that moved within their overscan", () => {
    expect(drawnFor({ startIndex: 4, endIndex: 5 }, rows(2, 7), drawn, 2)).toBe(true);
    expect(drawnFor({ startIndex: 8, endIndex: 9 }, rows(6, 11), drawn, 2)).toBe(true);
  });

  it("does not for a view that shows a row not drawn", () => {
    expect(drawnFor({ startIndex: 3, endIndex: 4 }, rows(1, 6), drawn, 2)).toBe(false);
    expect(drawnFor({ startIndex: 9, endIndex: 10 }, rows(7, 12), drawn, 2)).toBe(false);
  });

  it("does not once a row drawn starts elsewhere, as when corrections held back are written", () => {
    expect(drawnFor({ startIndex: 6, endIndex: 7 }, rows(4, 9, 468), drawn, 2)).toBe(false);
  });

  it("does not before any row is drawn, and asks for none while no view is known", () => {
    expect(
      drawnFor({ startIndex: 0, endIndex: 1 }, rows(0, 3), { view: null, starts: new Map() }, 2),
    ).toBe(false);
    expect(drawnFor(null, [], drawn, 2)).toBe(true);
  });
});

describe("opensItsSpace", () => {
  const view = { startIndex: 6 };

  it("opens a row that arrives in view or below it, wherever the reader stands", () => {
    for (const live of [true, false])
      for (const index of [6, 9]) expect(opensItsSpace("flow", index, view, live)).toBe(true);
  });

  it("opens one above the view only where the view follows the end", () => {
    expect(opensItsSpace("flow", 5, view, true)).toBe(true);
    expect(opensItsSpace("flow", 5, view, false)).toBe(false);
  });

  it("opens none that lies out of the flow of the rows in view", () => {
    expect(opensItsSpace("aside", 7, view, true)).toBe(false);
    expect(opensItsSpace("apart", 7, view, true)).toBe(false);
  });
});
