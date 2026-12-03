import { describe, expect, it } from "vitest";

import { popoverPlacement } from "../src/ui/popover-place";

const view = { width: 800, height: 600 };
const size = { width: 320, height: 180 };
const name = (left: number, top: number) => ({ top, bottom: top + 20, left });

describe("where a mention's popover hangs (Yuna, pli_46d69c49)", () => {
  it("hangs under the name, left edges aligned, while it fits", () => {
    expect(popoverPlacement(name(100, 100), size, view, 6, 8)).toEqual({
      top: 126,
      left: 100,
      above: false,
    });
  });

  it("moves left near the window's right edge, never past its left", () => {
    expect(popoverPlacement(name(700, 100), size, view, 6, 8).left).toBe(800 - 8 - 320);
    expect(popoverPlacement(name(700, 100), { width: 900, height: 180 }, view, 6, 8).left).toBe(8);
  });

  it("hangs above the name near the window's bottom", () => {
    expect(popoverPlacement(name(100, 500), size, view, 6, 8)).toEqual({
      top: 500 - 6 - 180,
      left: 100,
      above: true,
    });
  });

  it("takes the side with more room when it fits on neither", () => {
    const tall = { width: 320, height: 500 };
    expect(popoverPlacement(name(100, 400), tall, view, 6, 8).above).toBe(true);
    expect(popoverPlacement(name(100, 150), tall, view, 6, 8).above).toBe(false);
  });
});
