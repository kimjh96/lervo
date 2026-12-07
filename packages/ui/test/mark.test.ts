import { describe, expect, it } from "vitest";

import { MARK_COLORS, markColor, markLetter } from "../src/Mark/Mark";

describe("a mark", () => {
  it("picks the same color for an ID everywhere, within the defined colors", () => {
    expect(markColor("prj_a")).toBe(markColor("prj_a"));
    const colors = new Set(Array.from({ length: 200 }, (_, index) => markColor(`prj_${index}`)));
    expect([...colors].every((color) => color >= 1 && color <= MARK_COLORS)).toBe(true);
    expect(colors.size).toBe(MARK_COLORS);
  });

  it("shows a name's first grapheme, upper-cased when it has case", () => {
    expect(markLetter("argo")).toBe("A");
    expect(markLetter("  할 일 앱")).toBe("할");
    expect(markLetter("👩‍💻 team")).toBe("👩‍💻");
    expect(markLetter("")).toBe("?");
  });
});
