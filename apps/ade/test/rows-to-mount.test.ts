import { describe, expect, it } from "vitest";

import {
  firstInFlow,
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
