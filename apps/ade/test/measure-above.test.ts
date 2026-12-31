import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useMeasuredAbove } from "../src/features/conversation/view/conversation-list/measure-above";

const ROWS = [
  { index: 0, key: "reply" },
  { index: 1, key: "next" },
];

/** Two mounted rows at the live end, before the list has settled there, and how they landed. */
function twoRows(live = true, landed: "holds" | "stale" | null = null, keyScrolls = () => false) {
  const texts = ["reply", "next"];
  const measureNow = vi.fn<(index: number, overWords: boolean) => void>();
  const made: ReturnType<typeof useMeasuredAbove>[] = [];
  const List = () => {
    made.push(
      useMeasuredAbove(
        live,
        ROWS.length,
        (index) => ROWS[index]?.key ?? index,
        (index) => texts[index] ?? "",
        measureNow,
        () => landed,
        keyScrolls,
      ),
    );
    return null;
  };
  renderToStaticMarkup(createElement(List));
  const [above] = made;
  if (above === undefined) throw new Error("The list did not render.");
  return { above, texts, measureNow };
}

describe("useMeasuredAbove", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("measures a mounted row once, with the commit that changed it", () => {
    const { above, texts, measureNow } = twoRows();
    above.measured(0, false);
    above.measured(1, false);
    above.committed(null, ROWS, 0);
    expect(measureNow).not.toHaveBeenCalled();

    texts[1] = "next, under its speaker's name";
    above.committed(null, ROWS, 0);
    above.committed(null, ROWS, 0);
    expect(measureNow.mock.calls).toEqual([[1, false]]);
  });

  it("measures a row again, in a frame of its own, that unmounted after a commit changed it", () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
    const { above, texts } = twoRows(false);
    const heights = new Map(ROWS.map(({ key }) => [key, 26]));
    // The view stands on a third row, below both.
    const aside = () => above.rangeExtractor({ startIndex: 2, endIndex: 2, overscan: 0, count: 3 });
    above.measured(0, false);
    above.measured(1, false);
    above.committed(heights, ROWS, 2);
    expect(aside()).not.toContain(1);

    texts[1] = "next, under its speaker's name";
    above.committed(heights, ROWS, 2);
    expect(aside()).not.toContain(1);
    above.committed(heights, [], 2);
    expect(aside()).not.toContain(1);
    for (const frame of frames) frame();
    expect(aside()).toContain(1);
    expect(aside()).not.toContain(0);
  });

  it("leaves the rows above for once a key's scroll is over", () => {
    let frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
    let scrolls = true;
    const { above } = twoRows(true, null, () => scrolls);
    const aside = () => above.rangeExtractor({ startIndex: 2, endIndex: 2, overscan: 0, count: 3 });
    const passFrame = () => {
      const due = frames;
      frames = [];
      for (const frame of due) frame();
    };
    above.committed(new Map(), [], 2);
    passFrame();
    passFrame();
    expect(aside()).toEqual([2]);
    scrolls = false;
    passFrame();
    expect(aside()).toEqual([0, 1, 2]);
    expect(frames).toEqual([]);
  });

  it("measures a row again that unmounted while its space still opened, and not one that settled", () => {
    vi.stubGlobal("requestAnimationFrame", (frame: () => void) => {
      frame();
      return 0;
    });
    const { above } = twoRows(false);
    const heights = new Map(ROWS.map(({ key }) => [key, 26]));
    above.measured(0, true);
    above.measured(0, false);
    above.measured(1, true);
    above.committed(heights, ROWS, 2);
    above.committed(heights, [], 2);
    const mounted = above.rangeExtractor({ startIndex: 2, endIndex: 2, overscan: 0, count: 3 });
    expect(mounted).toEqual([1, 2]);
  });

  it("lets a row whose height no longer holds wait as a jump down puts it above the view", () => {
    const { above, texts } = twoRows(false);
    above.measured(0, false);
    above.measured(1, false);
    above.committed(new Map(ROWS.map(({ key }) => [key, 26])), [], 0);
    texts[1] = "next, at another width";
    const mounted = above.rangeExtractor({ startIndex: 2, endIndex: 2, overscan: 0, count: 3 });
    expect(mounted).toEqual([2]);
  });

  it("measures a row never measured at once away from the live end", () => {
    const { above } = twoRows(false);
    above.committed(new Map(), [], 0);
    const mounted = above.rangeExtractor({ startIndex: 2, endIndex: 2, overscan: 0, count: 3 });
    expect(mounted).toEqual([0, 1, 2]);
  });

  it("takes the height a row landed with, and lets one that no longer holds wait", () => {
    const range = { startIndex: 2, endIndex: 2, overscan: 0, count: 3 };
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
    const { above: holds } = twoRows(false, "holds");
    holds.committed(new Map(), [], 2);
    expect(holds.rangeExtractor(range)).toEqual([2]);
    expect(frames).toHaveLength(0);

    const { above: stale } = twoRows(false, "stale");
    stale.committed(new Map(), [], 2);
    expect(stale.rangeExtractor(range)).toEqual([2]);
    for (const frame of frames) frame();
    expect(stale.rangeExtractor(range)).toEqual([0, 1, 2]);
  });

  it("leaves a mounted row that was never measured to the browser", () => {
    const { above, texts, measureNow } = twoRows();
    above.measured(0, false);
    texts[1] = "next, under its speaker's name";
    above.committed(null, ROWS, 0);
    expect(measureNow).not.toHaveBeenCalled();
  });
});
