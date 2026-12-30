import { describe, expect, it } from "vitest";

import { runningForOf } from "../src/features/conversation/model/elapsed";

describe("how long work has run, in the opened lists", () => {
  it("reads to the minute, so a list that moves on every 30 seconds never lags by seconds", () => {
    expect(runningForOf(0)).toEqual({ shape: "under", hours: 0, minutes: 0 });
    expect(runningForOf(59_999)).toEqual({ shape: "under", hours: 0, minutes: 0 });
    expect(runningForOf(12 * 60_000 + 40_000)).toEqual({ shape: "m", hours: 0, minutes: 12 });
    expect(runningForOf(60 * 60_000)).toEqual({ shape: "h", hours: 1, minutes: 0 });
    expect(runningForOf(65 * 60_000)).toEqual({ shape: "hm", hours: 1, minutes: 5 });
  });
});
