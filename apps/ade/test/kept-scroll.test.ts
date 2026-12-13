import type { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it, vi } from "vitest";

import { keptScroll } from "../src/features/conversation/view/kept-scroll";

/**
 * A list the virtualizer scrolls, which records each write and stops a move at its ends. `wheel`
 * moves it as a wheel does, before its scroll event arrives; `heard` sends that event.
 */
function list(top: number, max = 100_000) {
  const listeners = new Map<string, () => void>();
  const element = {
    scrollTop: top,
    scrollBy: vi.fn(({ top: by }: { top: number }) => {
      element.scrollTop = Math.min(max, Math.max(0, element.scrollTop + by));
    }),
    scrollTo: vi.fn(),
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  const instance = {
    scrollElement: element,
    targetWindow: globalThis,
    options: { horizontal: false, isRtl: false, useScrollendEvent: true },
  } as unknown as Virtualizer<HTMLDivElement, Element>;
  const kept = keptScroll();
  const offsets: number[] = [];
  kept.observeElementOffset(instance, (offset) => offsets.push(offset));
  const scrollTo = (offset: number, options: { adjustments?: number; behavior?: ScrollBehavior }) =>
    kept.scrollToFn(offset, options, instance);
  return {
    element,
    offsets,
    scrollTo,
    wheel: (by: number) => {
      element.scrollTop += by;
    },
    heard: () => listeners.get("scroll")?.(),
  };
}

describe("the virtualizer's scroll writes", () => {
  it("keep a wheel step that has not been heard when a move is written", () => {
    const { element, scrollTo, wheel, heard } = list(1270);
    heard();
    wheel(-60);
    // An earlier page landed above: the virtualizer, still at 1270, keeps the reader's row in place.
    scrollTo(1270 + 11456, {});
    expect(element.scrollTop).toBe(1210 + 11456);
    expect(element.scrollTo).not.toHaveBeenCalled();
  });

  it("move by what was measured above the reader, from wherever the list is", () => {
    const { element, scrollTo, wheel, heard } = list(1270);
    heard();
    wheel(-60);
    scrollTo(1270, { adjustments: 24 });
    expect(element.scrollTop).toBe(1234);
  });

  it("carry the part of a pixel a move cannot take to the next move", () => {
    const { element, scrollTo, heard } = list(100);
    heard();
    scrollTo(100, { adjustments: 0.4 });
    scrollTo(100.4, { adjustments: 0.4 });
    scrollTo(100.8, { adjustments: 0.4 });
    scrollTo(101.2, { adjustments: -1.7 });
    // 0.4 stays, 0.8 takes 1 and leaves -0.2, 0.2 stays, and -1.5 takes -1, a half rounded up.
    expect(element.scrollBy.mock.calls).toEqual([[{ top: 1 }], [{ top: -1 }]]);
    expect(element.scrollTop).toBe(100);
  });

  it("hold where the list stopped at its end, so the rest of the move is made when it can be", () => {
    const { element, scrollTo, heard } = list(900, 1000);
    heard();
    scrollTo(900, { adjustments: 300 });
    expect(element.scrollTop).toBe(1000);
    // The list grew, and the virtualizer writes the offset it asked for again.
    scrollTo(1200, {});
    expect(element.scrollBy.mock.calls).toEqual([[{ top: 300 }], [{ top: 200 }]]);
  });

  it("scroll to an offset before the virtualizer has heard where the list is, and when smooth", () => {
    const { element, scrollTo, heard } = list(0);
    scrollTo(640, { behavior: "auto" });
    heard();
    scrollTo(320, { behavior: "smooth" });
    expect(element.scrollTo.mock.calls).toEqual([
      [{ top: 640, behavior: "auto" }],
      [{ top: 320, behavior: "smooth" }],
    ]);
    expect(element.scrollBy).not.toHaveBeenCalled();
  });

  it("tell the virtualizer each offset the list reports", () => {
    const { offsets, wheel, heard } = list(500);
    wheel(-60);
    heard();
    expect(offsets).toEqual([440]);
  });
});
