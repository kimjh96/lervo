import { describe, expect, it } from "vitest";

import { largestOfAll, largestStep } from "../src/platform/measure/opening-steps";

describe("an opening's largest step", () => {
  it("is not measured when no frame showed the opening", () => {
    expect(largestStep([])).toBeNull();
    expect(
      largestStep([
        { at: 0, time: null },
        { at: 16, time: null },
      ]),
    ).toBeNull();
  });

  it("names a frame that skipped 80 ms of the motion", () => {
    const frames = [0, 16, 96, 112].map((time, index) => ({ at: index * 16, time }));
    expect(largestStep(frames)).toBe(80);
  });

  it("measures across a frame that showed no time from the frame before it, not from zero", () => {
    expect(
      largestStep([
        { at: 0, time: 0 },
        { at: 16, time: 16 },
        { at: 32, time: null },
        { at: 48, time: 48 },
      ]),
    ).toBe(32);
  });

  it("counts a first frame drawn late as the start it skipped", () => {
    expect(
      largestStep([
        { at: 0, time: null },
        { at: 16, time: 60 },
        { at: 32, time: 76 },
      ]),
    ).toBe(60);
  });
});

describe("the largest step over every opening", () => {
  it("leaves nothing to judge when one opening was not measured", () => {
    expect(largestOfAll([12, null, 16, 14])).toBeNull();
    expect(largestOfAll([])).toBeNull();
  });

  it("is the largest when every opening was measured", () => {
    expect(largestOfAll([12, 17, 16, 14])).toBe(17);
  });
});
