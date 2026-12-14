import type { Virtualizer } from "@tanstack/react-virtual";
import { describe, expect, it, vi } from "vitest";

import { keptScroll } from "../src/features/conversation/view/kept-scroll";

const VIEW = 900;

/**
 * A list laid out from its end, as the conversation's scroller is: its scroll position is 0 at the
 * end and below zero towards the start, and the browser keeps that position when the list grows,
 * so the view keeps its distance from the end, unless the list shrinks past the view, which stops
 * at the start. Its height is rounded to a whole pixel, as the browser reports it, and counts the
 * room the view lays out under the rows. It records each write and stops a move at its ends. `grow` changes the rows' or the room's height as a layout
 * does; `measure` changes only the virtualizer's sizes, as a row measured ahead of its layout does;
 * `heard` sends a scroll event; `readBack` makes the virtualizer keep its own write's target when
 * it next hears the list, as it does for a write it hears back. `exact` is how far the view stands
 * below the list's start to the fraction, where the rows stand on the screen.
 */
function list(rows: number, top: number, below = 0) {
  const listeners = new Map<string, () => void>();
  const size = { rows, below, ahead: 0, remainder: 0 };
  const element = {
    scrollTop: top,
    clientHeight: VIEW,
    get scrollHeight() {
      return Math.round(size.rows + size.below + size.remainder);
    },
    style: {
      setProperty: (name: string, value: string) => {
        expect(name).toBe("--scroll-remainder");
        size.remainder = Number.parseFloat(value);
      },
    },
    scrollBy: vi.fn(({ top: by }: { top: number }) => {
      const start = -(element.scrollHeight - VIEW);
      element.scrollTop = Math.min(0, Math.max(start, element.scrollTop + by));
    }),
    scrollTo: vi.fn(),
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    removeEventListener: (type: string) => listeners.delete(type),
  };
  let kept: number | null = null;
  const instance = {
    scrollOffset: null as number | null,
    scrollElement: element,
    targetWindow: globalThis,
    options: { horizontal: false, isRtl: false, useScrollendEvent: true },
    getTotalSize: () => size.rows + size.ahead,
  } as unknown as Virtualizer<HTMLDivElement, Element>;
  const scroll = keptScroll();
  const offsets: number[] = [];
  scroll.observeElementOffset(instance, (offset) => {
    offsets.push(offset);
    instance.scrollOffset = kept ?? offset;
    kept = null;
  });
  const target = element as unknown as HTMLElement;
  scroll.settle(target, size.rows, size.below, false);
  return {
    element,
    offsets,
    scrollTo: (offset: number, options: { adjustments?: number; behavior?: ScrollBehavior }) =>
      scroll.scrollToFn(offset, options, instance),
    settle: (end = false) => scroll.settle(target, size.rows, size.below, end),
    readBack: (offset: number) => {
      kept = offset;
    },
    measure: (by: number) => {
      size.ahead += by;
    },
    grow: (by: { rows?: number; below?: number }) => {
      size.rows += by.rows ?? 0;
      // A layout that commits rows the virtualizer measured ahead of it catches up with them; rows
      // it drops were never measured ahead.
      size.ahead -= Math.min(size.ahead, Math.max(0, by.rows ?? 0));
      size.below += by.below ?? 0;
      element.scrollTop = Math.max(-(element.scrollHeight - VIEW), element.scrollTop);
    },
    heard: () => listeners.get("scroll")?.(),
    exact: () => element.scrollTop + size.rows + size.below + size.remainder - VIEW,
    remainder: () => size.remainder,
  };
}

describe("the virtualizer's scroll writes", () => {
  it("count the pixel the browser takes back from past the list's end when a later page lands", () => {
    // Linux WebKit ended a list whose height is not a whole pixel at 1, past zero. A later page that
    // lands below the reader ends the list at 0, and the browser stops the view there itself (CI
    // run 49170124360: the write found 0 where the reader had rested at 1).
    const { element, settle, grow, heard, exact } = list(10_000, 1);
    heard();
    const at = exact();
    grow({ rows: 39_001 });
    element.scrollTop = 0;
    settle();
    expect(exact()).toBe(at);
  });

  it("write nothing when an earlier page lands above the reader", () => {
    const { element, scrollTo, settle, grow, heard } = list(10_000, -2000);
    heard();
    // The virtualizer keeps the reader's row by moving its offset by the page; the browser kept it.
    grow({ rows: 11_456 });
    scrollTo(10_000 - VIEW - 2000 + 11_456, {});
    settle();
    expect(element.scrollTop).toBe(-2000);
    expect(element.scrollBy).not.toHaveBeenCalled();
  });

  it("measure an earlier page's move from the offset the virtualizer holds, not the list's pixel", () => {
    const { element, scrollTo, settle, grow, heard, readBack } = list(10_000, -2000);
    heard();
    const at = 10_000 - VIEW - 2000;
    // A move of less than half a pixel stays with the virtualizer, and the list keeps its pixel.
    scrollTo(at, { adjustments: 0.421875 });
    readBack(at + 0.421875);
    heard();
    grow({ rows: 11_436 });
    scrollTo(at + 0.421875 + 11_436, {});
    settle();
    expect(element.scrollBy).not.toHaveBeenCalled();
    expect(element.scrollTop).toBe(-2000);
  });

  it("write nothing when a row above the reader is measured anew", () => {
    const { element, scrollTo, settle, grow, heard } = list(10_000, -2000);
    heard();
    grow({ rows: 24 });
    scrollTo(10_000 - VIEW - 2000, { adjustments: 24 });
    settle();
    expect(element.scrollBy).not.toHaveBeenCalled();
  });

  it("make a move a row's measure asked for in the layout that commits its height", () => {
    const { element, scrollTo, settle, measure, grow, heard } = list(10_000, -2000);
    heard();
    // A row above the reader measures itself as it mounts, in the commit of a layout rendered
    // before the measure: that layout keeps the row's old height.
    measure(127);
    scrollTo(10_000 - VIEW - 2000, { adjustments: 127 });
    settle();
    grow({ rows: 127 });
    settle();
    expect(element.scrollBy).not.toHaveBeenCalled();
    expect(element.scrollTop).toBe(-2000);
  });

  it("write nothing when an earlier page lands in a layout a row's measure ran ahead of", () => {
    const { element, scrollTo, settle, measure, grow, heard } = list(10_000, -2000);
    heard();
    const at = 10_000 - VIEW - 2000;
    // The layout commits an earlier page above the reader, and the virtualizer keeps the reader's
    // row by the page; the browser kept it.
    grow({ rows: 1000 });
    scrollTo(at + 1000, {});
    // In the same commit, a rendered row is measured anew before the layout settles: that layout
    // keeps the row's old height.
    measure(20);
    scrollTo(at + 1000, { adjustments: 20 });
    settle();
    grow({ rows: 20 });
    settle();
    expect(element.scrollBy).not.toHaveBeenCalled();
    expect(element.scrollTop).toBe(-2000);
  });

  it("move towards the start by what grew below the reader, which the virtualizer did not ask", () => {
    const { element, settle, grow, heard } = list(10_000, -2000);
    heard();
    grow({ rows: 30 });
    settle();
    grow({ below: 50 });
    settle();
    expect(element.scrollBy.mock.calls).toEqual([[{ top: -30 }], [{ top: -50 }]]);
    expect(element.scrollTop).toBe(-2080);
  });

  it("keep a reader at the start in place when the list drops more below them than lies above", () => {
    const { element, offsets, settle, grow, heard } = list(10_000, -(10_000 - VIEW));
    heard();
    grow({ rows: -3000 });
    settle();
    expect(element.scrollBy).not.toHaveBeenCalled();
    expect(element.scrollTop).toBe(-(7000 - VIEW));
    expect(offsets.at(-1)).toBe(0);
  });

  it("keep a reader at the start in place when the list drops a part of a pixel with its pages", () => {
    const { element, settle, grow, heard, exact } = list(10_000.375, -(10_000 - VIEW));
    heard();
    const before = exact();
    // The list's height is rounded, so its scroll position moves by 3000 for a drop of 3000.72.
    grow({ rows: -3000.71875 });
    settle();
    expect(element.scrollBy).not.toHaveBeenCalled();
    expect(element.scrollTop).toBe(-(7000 - VIEW));
    expect(exact()).toBe(before);
  });

  it("keep a reader at the start to the fraction as later pages drop below them", () => {
    const { element, settle, grow, heard, exact, remainder } = list(
      92_908.734_375,
      -(92_909 - VIEW),
    );
    heard();
    const before = exact();
    // The drops the layout scene saw while a reader rested at the start (pli_b157f0b4).
    for (const page of [-23_670.078_125, -17_217.375, -0.5]) {
      grow({ rows: page });
      settle();
      expect(exact()).toBe(before);
      expect(remainder()).toBeGreaterThanOrEqual(0);
      expect(remainder()).toBeLessThan(1);
      // The room's part can round the list's height up a pixel, which the browser keeps below the
      // view; the write that takes that pixel back leaves the reader at the start.
      expect(element.scrollTop).toBe(-(element.scrollHeight - VIEW));
    }
    for (const [{ top }] of element.scrollBy.mock.calls) expect(top).toBe(-1);
  });

  it("keep a reader near the start in place by the part of a drop the browser could not keep", () => {
    const { element, offsets, settle, grow, heard } = list(10_000, -(10_000 - VIEW - 1000));
    heard();
    grow({ rows: -3000 });
    settle();
    expect(element.scrollBy.mock.calls).toEqual([[{ top: 1000 }]]);
    expect(offsets.at(-1)).toBe(1000);
  });

  it("write nothing at the live end, and tell the virtualizer the offset the list grew to", () => {
    const { element, offsets, settle, grow, heard } = list(10_000, 0);
    heard();
    grow({ rows: 120 });
    settle(true);
    expect(element.scrollBy).not.toHaveBeenCalled();
    expect(offsets.at(-1)).toBe(10_120 - VIEW);
  });

  it("write a move with no layout to come at once", () => {
    const { element, scrollTo, heard } = list(10_000, -2000);
    heard();
    scrollTo(10_000 - VIEW - 2000 + 500, {});
    expect(element.scrollBy.mock.calls).toEqual([[{ top: 500 }]]);
  });

  it("lay the part of a pixel a move cannot take out as room under the rows", () => {
    const { element, scrollTo, heard, exact, remainder } = list(10_000, -2000);
    heard();
    const at = 10_000 - VIEW - 2000;
    scrollTo(at, { adjustments: 0.375 });
    scrollTo(at + 0.375, { adjustments: 0.375 });
    scrollTo(at + 0.75, { adjustments: 0.375 });
    scrollTo(at + 1.125, { adjustments: -1.625 });
    // 0.375 and 0.75 are room, 1.125 takes 1 and leaves 0.125, and -1.5 takes -2 and leaves 0.5.
    expect(element.scrollBy.mock.calls).toEqual([[{ top: 1 }], [{ top: -2 }]]);
    expect(remainder()).toBe(0.5);
    expect(exact()).toBe(at - 0.5);
  });

  it("keep the reader's row to the fraction as later pages land below them", () => {
    const { element, settle, grow, heard, exact, remainder } = list(68_566.625, -2000, 44.375);
    heard();
    const before = exact();
    // The heights of the later pages the probe saw land in the layout scene (pli_c053a5bb).
    for (const page of [19_732.375, 17_407, 17_217.375, -23_633.4375]) {
      grow({ rows: page });
      settle();
      expect(exact()).toBe(before);
      expect(remainder()).toBeGreaterThanOrEqual(0);
      expect(remainder()).toBeLessThan(1);
    }
    for (const [{ top }] of element.scrollBy.mock.calls) expect(Number.isInteger(top)).toBe(true);
  });

  it("lay out no room under the rows at the live end", () => {
    const { settle, grow, heard, remainder } = list(10_000, -2000);
    heard();
    grow({ rows: 30.5 });
    settle();
    expect(remainder()).toBe(0.5);
    settle(true);
    expect(remainder()).toBe(0);
  });

  it("scroll smoothly to an offset counted from the list's start", () => {
    const { element, scrollTo, heard } = list(10_000, 0);
    heard();
    scrollTo(320, { behavior: "smooth" });
    expect(element.scrollTo.mock.calls).toEqual([
      [{ top: 320 - (10_000 - VIEW), behavior: "smooth" }],
    ]);
    expect(element.scrollBy).not.toHaveBeenCalled();
  });

  it("tell the virtualizer each offset the list reports, counted from the list's start", () => {
    const { element, offsets, heard } = list(10_000, -500);
    element.scrollTop -= 60;
    heard();
    // The first offset is the one the list reports as the virtualizer starts to listen.
    expect(offsets).toEqual([10_000 - VIEW - 500, 10_000 - VIEW - 560]);
  });
});
