import { describe, expect, it } from "vitest";

import {
  atLiveEnd,
  LIVE_END_PX,
  loadsLater,
  PREFETCH_VIEWPORTS,
  withinReach,
  withinReachOfStart,
} from "../src/features/conversation/view/live-end";

/**
 * A list that lays out from its end, standing `above` pixels above it, whose rows reach `past` px
 * past the scroll's zero.
 */
function list(above: number, clientHeight = 600, scrollHeight = 0, past = 0): HTMLElement {
  const firstElementChild = { style: { marginBlockEnd: past > 0 ? `${String(-past)}px` : "" } };
  return {
    scrollTop: past - above,
    clientHeight,
    scrollHeight,
    firstElementChild,
  } as unknown as HTMLElement;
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

  it("asks for no later page while one waits for the reader's rest, wherever the view stands", () => {
    // pli_39f42f88, layout check under load, 2026-12-15: asked for by the end of the window shown
    // while one waited, 272 items whose heights nobody knew landed at one rest.
    expect(loadsLater(list(0), { room: 177, waits: false })).toBe(true);
    expect(loadsLater(list(0), { room: 177, waits: true })).toBe(false);
    expect(loadsLater(list(600 * PREFETCH_VIEWPORTS), { room: 0, waits: false })).toBe(false);
  });

  it("counts the rows that reach past the scroll's zero into the view's distance from the end", () => {
    // pli_570049f8: a room below zero moves the list's end below the scroll's zero, and the scroll
    // runs past zero to it. Read from the scroll alone, a reader 300 px above that end stood at
    // the live end, and the list followed the end over their scroll.
    expect(atLiveEnd(list(300, 600, 0, 300), false)).toBe(false);
    expect(atLiveEnd(list(0, 600, 0, 300), false)).toBe(true);
    expect(withinReach(list(600 * PREFETCH_VIEWPORTS, 600, 0, 300), -300)).toBe(false);
    expect(withinReachOfStart(list(9400, 600, 10_000, 300))).toBe(true);
    expect(withinReachOfStart(list(9400 - 600 * PREFETCH_VIEWPORTS, 600, 10_000, 300))).toBe(false);
  });

  it("counts the reader within reach of the start as near as the next earlier page loads", () => {
    const reach = 600 * PREFETCH_VIEWPORTS;
    // A list of 10,000 px whose view of 600 px stands at its start, 9,400 px above its end.
    expect(withinReachOfStart(list(9400, 600, 10_000))).toBe(true);
    expect(withinReachOfStart(list(9400 - reach + 1, 600, 10_000))).toBe(true);
    expect(withinReachOfStart(list(9400 - reach, 600, 10_000))).toBe(false);
  });
});
