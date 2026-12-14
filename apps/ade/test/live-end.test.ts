import { describe, expect, it } from "vitest";

import {
  atLiveEnd,
  LIVE_END_PX,
  PREFETCH_VIEWPORTS,
  withinReach,
} from "../src/features/conversation/view/live-end";

/** A list that lays out from its end, standing `above` pixels above it. */
function list(above: number, clientHeight = 600): HTMLElement {
  return { scrollTop: -above, clientHeight } as unknown as HTMLElement;
}

describe("live end", () => {
  it("counts a bounce within its slack as the live end, unless a later page waits", () => {
    expect(atLiveEnd(list(LIVE_END_PX), false)).toBe(true);
    expect(atLiveEnd(list(LIVE_END_PX + 1), false)).toBe(false);
    expect(atLiveEnd(list(0), true)).toBe(false);
  });

  it("counts the reader within reach of the end as near as the next later page loads", () => {
    const reach = 600 * PREFETCH_VIEWPORTS;
    // What waited lands here, away from the list's end, where the browser keeps the reader's place.
    expect(withinReach(list(reach - 1))).toBe(true);
    expect(withinReach(list(LIVE_END_PX + 1))).toBe(true);
    expect(withinReach(list(reach))).toBe(false);
  });

  it("measures reach from the window's last row, above the room kept below it", () => {
    const reach = 600 * PREFETCH_VIEWPORTS;
    expect(withinReach(list(reach + 100), 100 + 1)).toBe(true);
    expect(withinReach(list(reach + 100), 100)).toBe(false);
  });
});
