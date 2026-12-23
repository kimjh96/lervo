import { describe, expect, it } from "vitest";

import { withUnmeasuredAbove } from "../src/features/conversation/view/rows-to-mount";

const range = { startIndex: 6, endIndex: 7, overscan: 1, count: 10 };
const measuredBut =
  (...missing: number[]) =>
  (index: number) =>
    !missing.includes(index);

describe("withUnmeasuredAbove", () => {
  it("mounts only the rows around the view once every row above is measured", () => {
    expect(withUnmeasuredAbove(range, measuredBut())).toEqual([5, 6, 7, 8]);
  });

  it("mounts every row from the first one not measured, with none left out between", () => {
    expect(withUnmeasuredAbove(range, measuredBut(2, 4))).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  it("leaves rows below the view alone", () => {
    expect(withUnmeasuredAbove(range, measuredBut(9))).toEqual([5, 6, 7, 8]);
  });
});
