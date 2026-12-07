import { describe, expect, it } from "vitest";

import { insideWindow, menuOrigin, menuPlacement } from "../src/placement/menu-place";

const view = { width: 960, height: 600 };
const menu = { width: 300, height: 760, rowHeight: 46 };

describe("a menu's placement", () => {
  it("hangs 4 px below its control and caps its height 8 px above the window's bottom", () => {
    const placed = menuPlacement({ left: 180, top: 40, bottom: 60, width: 20 }, menu, view);
    expect(placed).toEqual({ top: 64, left: 180, maxHeight: 528, above: false });
  });

  it("opens above only when fewer than three rows fit below and more fit above", () => {
    const low = { left: 180, top: 520, bottom: 540, width: 20 };
    expect(menuPlacement(low, menu, view)).toEqual({
      top: 8,
      left: 180,
      maxHeight: 508,
      above: true,
    });
    // Three rows fit below: it stays below, scrolling inside.
    const middle = { left: 180, top: 300, bottom: 320, width: 20 };
    expect(menuPlacement(middle, menu, view).above).toBe(false);
  });

  it("moves inward at the window's side and keeps its whole height when it fits", () => {
    const short = { width: 300, height: 120, rowHeight: 46 };
    expect(menuPlacement({ left: 800, top: 40, bottom: 60, width: 20 }, short, view)).toEqual({
      top: 64,
      left: 652,
      maxHeight: 528,
      above: false,
    });
  });

  it("holds a list inside the window's sides, such as the suggestions near the right edge", () => {
    expect(insideWindow(800, 300, 960)).toBe(652);
    expect(insideWindow(2, 300, 960)).toBe(8);
    expect(insideWindow(100, 300, 960)).toBe(100);
  });

  it("rises from its control's leading edge, also when it moved inward or opens above", () => {
    const anchor = { left: 800, top: 40, bottom: 60, width: 20 };
    expect(menuOrigin(anchor, { top: 64, left: 652, maxHeight: 528, above: false })).toBe(
      "148px 0",
    );
    expect(menuOrigin(anchor, { top: 64, left: 800, maxHeight: 528, above: false })).toBe("0px 0");
    expect(menuOrigin(anchor, { top: 0, left: 800, maxHeight: 30, above: true })).toBe("0px 100%");
  });
});
