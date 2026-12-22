import { describe, expect, it } from "vitest";

import { distanceFromEnd, standsAtEnd } from "../src/features/conversation/view/live-end";

/** A scroller 500 px tall holding 2,000 px, scrolled to `scrollTop`; its end is 1,500. */
const at = (scrollTop: number) => ({ scrollTop, scrollHeight: 2000, clientHeight: 500 });

describe("distanceFromEnd", () => {
  it("counts a bounce past the end as the end, not as a scroll up", () => {
    expect(distanceFromEnd(at(1536))).toBe(0);
    expect(standsAtEnd(at(1536))).toBe(true);
  });

  it("keeps a fractional rest at the end at the end", () => {
    expect(distanceFromEnd(at(1499.5))).toBe(0.5);
    expect(standsAtEnd(at(1499.5))).toBe(true);
    expect(standsAtEnd(at(1500))).toBe(true);
  });

  it("counts a scroll up from the end by how far it went", () => {
    expect(distanceFromEnd(at(1380))).toBe(120);
    expect(standsAtEnd(at(1495))).toBe(false);
    expect(standsAtEnd(at(1380))).toBe(false);
  });
});
