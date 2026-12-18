import { describe, expect, it } from "vitest";

import { distanceFromEnd, standsAtEnd } from "../src/features/conversation/view/live-end";

const at = (scrollTop: number) => ({ scrollTop });

describe("distanceFromEnd", () => {
  it("counts a bounce past the end as the end, not as a scroll up", () => {
    expect(distanceFromEnd(36)).toBe(0);
    expect(standsAtEnd(at(36))).toBe(true);
  });

  it("keeps a fractional rest at the end at the end", () => {
    expect(distanceFromEnd(-0.5)).toBe(0.5);
    expect(standsAtEnd(at(-0.5))).toBe(true);
    expect(standsAtEnd(at(0))).toBe(true);
  });

  it("counts a scroll up from the end by how far it went", () => {
    expect(distanceFromEnd(-120)).toBe(120);
    expect(standsAtEnd(at(-5))).toBe(false);
    expect(standsAtEnd(at(-120))).toBe(false);
  });
});
