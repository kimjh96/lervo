import { describe, expect, it } from "vitest";

import { standsAtEnd } from "../src/features/conversation/view/live-end";

/** Where a 600 px view of a 1,000 px conversation scrolls to at its end. */
const END = 400;

describe("standsAtEnd", () => {
  it("counts a scroll past the end as the end, not as a scroll up", () => {
    expect(standsAtEnd(END + 36, END)).toBe(true);
  });

  it("keeps a fractional rest at the end at the end", () => {
    expect(standsAtEnd(END - 0.5, END)).toBe(true);
    expect(standsAtEnd(END, END)).toBe(true);
  });

  it("counts a scroll up of more than 4 px as leaving the end", () => {
    expect(standsAtEnd(END - 4, END)).toBe(true);
    expect(standsAtEnd(END - 5, END)).toBe(false);
    expect(standsAtEnd(END - 120, END)).toBe(false);
  });

  it("counts a conversation shorter than its view as standing at its end", () => {
    expect(standsAtEnd(0, 0)).toBe(true);
  });
});
