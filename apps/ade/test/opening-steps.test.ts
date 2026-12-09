import { describe, expect, it } from "vitest";

import { largestOfAll, largestOfMotions, largestStep } from "../src/platform/measure/opening-steps";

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

describe("the largest step over an opening's motions", () => {
  it("is the surface's skip, not a short fade that ended first and stopped its clock", () => {
    // Orin's scene E: a 60 ms live-region fade plays, then the surface's 200 ms opening is added
    // and a 260 ms frame shows it already finished.
    const fade = [16, 32, 48, 60, 60, 60].map((time, index) => ({ at: index * 16, time }));
    const surface = [
      { at: 80, time: null },
      { at: 340, time: 200 },
      { at: 356, time: 200 },
    ];
    expect(largestStep(fade)).toBe(16);
    expect(largestOfMotions([fade, surface])).toBe(200);
  });

  it("counts a motion that ended before any frame showed it as its whole length", () => {
    expect(largestOfMotions([[{ at: 0, time: 16 }], [{ at: 260, time: 200 }]])).toBe(200);
  });

  it("is not measured when no motion showed", () => {
    expect(largestOfMotions([])).toBeNull();
    expect(largestOfMotions([[{ at: 0, time: null }]])).toBeNull();
  });
});
