import { describe, expect, it } from "vitest";

import { popoverOrigin, popoverPlacement } from "../src/ui/popover-place";

const view = { width: 800, height: 600 };
const size = { width: 320, height: 180 };
const name = (left: number, top: number) => ({ top, bottom: top + 20, left });
const at = { gap: 6, margin: 8 };

describe("where a mention's popover hangs (Yuna, pli_46d69c49)", () => {
  it("hangs under the name, left edges aligned, while it fits", () => {
    expect(popoverPlacement(name(100, 100), size, view, at)).toEqual({
      top: 126,
      left: 100,
      above: false,
    });
  });

  it("moves left near the window's right edge, never past its left", () => {
    expect(popoverPlacement(name(700, 100), size, view, at).left).toBe(800 - 8 - 320);
    expect(popoverPlacement(name(700, 100), { width: 900, height: 180 }, view, at).left).toBe(8);
  });

  it("hangs above the name near the window's bottom", () => {
    expect(popoverPlacement(name(100, 500), size, view, at)).toEqual({
      top: 500 - 6 - 180,
      left: 100,
      above: true,
    });
  });

  it("takes the side with more room when it fits on neither", () => {
    const tall = { width: 320, height: 500 };
    expect(popoverPlacement(name(100, 400), tall, view, at).above).toBe(true);
    expect(popoverPlacement(name(100, 150), tall, view, at).above).toBe(false);
  });
});

describe("where a list over the working line hangs (surface audit, pli_0656df55)", () => {
  const line = { top: 540, bottom: 560, left: 40 };
  const above = { side: "above", gap: 8, margin: 8 } as const;

  it("hangs above the line while it fits there", () => {
    expect(popoverPlacement(line, size, view, above)).toEqual({
      top: 540 - 8 - 180,
      left: 40,
      above: true,
    });
  });

  it("hangs below only when it fits there and not above", () => {
    const high = { top: 60, bottom: 80, left: 40 };
    expect(popoverPlacement(high, size, view, above).above).toBe(false);
    const tall = { width: 320, height: 560 };
    expect(popoverPlacement(line, tall, view, above).above).toBe(true);
  });

  it("rises from the middle of the control that opened it, at the edge it hangs from", () => {
    const placed = popoverPlacement(line, size, view, above);
    expect(popoverOrigin(placed, 140)).toBe("100px bottom");
    expect(popoverOrigin(popoverPlacement(name(100, 100), size, view, at), null)).toBe("left top");
  });
});
