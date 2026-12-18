import { describe, expect, it } from "vitest";

import { type Read, strayCount } from "../src/platform/measure/reading";

function found(steps: number, readSteps: number, strays: number): Read {
  return {
    steps,
    landings: 0,
    readSteps,
    strays,
    maxPx: 0,
    letGo: 0,
    writes: 0,
    movingWrites: 0,
    movingNamed: [],
    frames: [],
    named: [],
    pastEndMaxPx: 0,
    pastEndSteps: 0,
    pastZeroMaxPx: 0,
    alertStep: null,
    stepOffsets: [],
    stepWrites: [],
  };
}

describe("strayCount", () => {
  it("adds the strays of reads that read their held row", () => {
    expect(strayCount(found(600, 54, 2), found(120, 120, 1))).toBe(3);
  });

  it("reports 0 only when the reads read steps and none strayed", () => {
    expect(strayCount(found(600, 54, 0))).toBe(0);
  });

  it("reports unknown when a read took steps and read none of them", () => {
    expect(strayCount(found(600, 0, 0))).toBe("unknown");
    expect(strayCount(found(600, 54, 2), found(600, 0, 0))).toBe("unknown");
  });

  it("counts a read with no steps as checking nothing to stray", () => {
    expect(strayCount(found(0, 0, 0))).toBe(0);
  });
});
