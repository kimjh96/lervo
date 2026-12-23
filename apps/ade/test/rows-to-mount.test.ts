import { describe, expect, it } from "vitest";

import { firstInFlow, withRowsToMeasure } from "../src/features/conversation/view/rows-to-mount";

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

describe("firstInFlow", () => {
  it("is the first row the overscan reaches, and never before the list's first", () => {
    expect(firstInFlow({ startIndex: 6 }, 1)).toBe(5);
    expect(firstInFlow({ startIndex: 3 }, 8)).toBe(0);
  });

  it("is the list's first row before the view is known", () => {
    expect(firstInFlow(null, 8)).toBe(0);
  });
});
