import { describe, expect, it } from "vitest";

import {
  atLiveEnd,
  endWithinReach,
  LIVE_END_PX,
  PREFETCH_VIEWPORTS,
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

  it("reaches the end of what the list shows within the distance the next page loads at", () => {
    const reach = 600 * PREFETCH_VIEWPORTS;
    expect(endWithinReach(list(reach - 1))).toBe(true);
    expect(endWithinReach(list(reach))).toBe(false);
  });
});
