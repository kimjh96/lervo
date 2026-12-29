import { describe, expect, it } from "vitest";

import { scrollSides } from "../src/scroll/scroll-sides";

describe("the sides of a block that scrolls sideways", () => {
  const block = { clientWidth: 400, scrollWidth: 1000 };

  it("hides words only to the right at its start, and only to the left at its end", () => {
    expect(scrollSides({ ...block, scrollLeft: 0 })).toEqual({ left: false, right: true });
    expect(scrollSides({ ...block, scrollLeft: 300 })).toEqual({ left: true, right: true });
    // WebKit reports fractional offsets, so the last pixel counts as the end.
    expect(scrollSides({ ...block, scrollLeft: 599.5 })).toEqual({ left: true, right: false });
  });

  it("hides nothing when every line fits", () => {
    expect(scrollSides({ scrollLeft: 0, clientWidth: 400, scrollWidth: 400 })).toEqual({
      left: false,
      right: false,
    });
  });
});
