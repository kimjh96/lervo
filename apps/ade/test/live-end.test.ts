import { describe, expect, it } from "vitest";

import {
  atLiveEnd,
  endScroll,
  followTurn,
  fromEnd,
  heardScroll,
  jumpTurn,
  LIVE_END_PX,
  loadsLater,
  movedUnheard,
  PREFETCH_VIEWPORTS,
  withinReach,
  withinReachOfStart,
} from "../src/features/conversation/view/live-end";

/** A list that lays out from its end, standing `above` pixels above it. */
function list(above: number, clientHeight = 600, scrollHeight = 0): HTMLElement {
  return { scrollTop: -above, clientHeight, scrollHeight } as unknown as HTMLElement;
}

describe("live end", () => {
  it("counts a bounce within its slack as the live end, unless a later page waits", () => {
    expect(atLiveEnd(list(LIVE_END_PX), false)).toBe(true);
    expect(atLiveEnd(list(LIVE_END_PX + 1), false)).toBe(false);
    expect(atLiveEnd(list(0), true)).toBe(false);
  });

  it("leaves the live end on the reader's own move up, inside its slack too", () => {
    const at = (above: number, scroll: { byUser: boolean; movedUp: boolean }) =>
      followTurn(list(above), { ...scroll, hasLater: false });
    // Past-end scene, 2026-12-16 (pli_570049f8): a read up 4 px a frame from the end, as the reply
    // grew, counted as the end each time and was written back there for 150 steps.
    expect(at(LIVE_END_PX, { byUser: true, movedUp: true })).toBe("leave");
    expect(at(1, { byUser: true, movedUp: true })).toBe("leave");
    // A view at its end can stand a fraction above it, where the scroll cannot reach.
    expect(at(0.5, { byUser: true, movedUp: true })).toBe("return");
    // The view's own scroll, or a move down, lands within the slack as the end.
    expect(at(LIVE_END_PX, { byUser: false, movedUp: true })).toBe("return");
    expect(at(LIVE_END_PX, { byUser: true, movedUp: false })).toBe("return");
    expect(at(LIVE_END_PX + 1, { byUser: false, movedUp: true })).toBe("keep");
    expect(followTurn(list(0), { byUser: false, movedUp: false, hasLater: true })).toBe("keep");
  });

  it("judges a heard scroll from the view's own write not heard yet, else the last scroll heard", () => {
    // Bora on pli_4daf09fb, 2026-12-16: the reader stood 3 px up, the view wrote the end, and the
    // reader moved 2 px up before that write was heard. From the last scroll heard, -2 was a move
    // down from -3, and the reader was held at the end.
    expect(heardScroll({ heard: -3, own: 0 }, -2, true)).toEqual({ byUser: true, movedUp: true });
    // The write itself, heard: the view's own scroll, no move.
    expect(heardScroll({ heard: -3, own: 0 }, 0, true)).toEqual({ byUser: false, movedUp: false });
    // With no write waiting, the last scroll heard decides, and only recent input is the reader's.
    expect(heardScroll({ heard: -3, own: null }, -2, true)).toEqual({
      byUser: true,
      movedUp: false,
    });
    expect(heardScroll({ heard: 0, own: null }, -2, false)).toEqual({
      byUser: false,
      movedUp: true,
    });
  });

  it("counts the view's own write not heard yet as no move of the reader's", () => {
    // Read against the last scroll heard, the view's own write counted as the reader's move, and the
    // next growth in that frame was not followed (Bora on pli_4daf09fb).
    expect(movedUnheard({ heard: -3, own: 0 }, 0)).toBe(false);
    expect(movedUnheard({ heard: -3, own: 0 }, -2)).toBe(true);
    expect(movedUnheard({ heard: -3, own: null }, -3)).toBe(false);
    expect(movedUnheard({ heard: -3, own: null }, -3.5)).toBe(false);
  });

  it("counts from the end of the rows drawn past the list's end, where the scroll reaches past zero", () => {
    // A room 200 px below zero draws the rows that far past the list's end (pli_bd3de1ae).
    const past = (scrollTop: number) =>
      ({
        scrollTop,
        clientHeight: 600,
        scrollHeight: 0,
        firstElementChild: { getAttribute: () => "200" },
      }) as unknown as HTMLElement;
    expect(fromEnd(past(200))).toBe(0);
    expect(atLiveEnd(past(200), false)).toBe(true);
    expect(fromEnd(past(0))).toBe(200);
    expect(atLiveEnd(past(0), false)).toBe(false);
    // A move to the end lands past zero, where the view reads as at the live end.
    expect(endScroll(past(0))).toBe(200);
    expect(atLiveEnd(past(endScroll(past(0))), false)).toBe(true);
    expect(endScroll(list(300))).toBe(0);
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

  it("counts the reader within reach of the start as near as the next earlier page loads", () => {
    const reach = 600 * PREFETCH_VIEWPORTS;
    // A list of 10,000 px whose view of 600 px stands at its start, 9,400 px above its end.
    expect(withinReachOfStart(list(9400, 600, 10_000))).toBe(true);
    expect(withinReachOfStart(list(9400 - reach + 1, 600, 10_000))).toBe(true);
    expect(withinReachOfStart(list(9400 - reach, 600, 10_000))).toBe(false);
  });

  it("lands a jump once the view is live, waits while a line is held, and drops it when the reader leaves", () => {
    // A jump from a window that ends before the live end: not live until the newest page shows.
    expect(jumpTurn({ following: true, live: false, holding: false })).toBe("wait");
    expect(jumpTurn({ following: true, live: true, holding: false })).toBe("land");
    expect(jumpTurn({ following: true, live: true, holding: true })).toBe("wait");
    expect(jumpTurn({ following: false, live: false, holding: false })).toBe("drop");
    expect(jumpTurn({ following: false, live: true, holding: true })).toBe("drop");
  });
});
