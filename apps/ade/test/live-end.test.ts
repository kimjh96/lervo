import { describe, expect, it } from "vitest";

import { atLiveEnd, LIVE_END_PX } from "../src/features/conversation/view/live-end";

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
});
