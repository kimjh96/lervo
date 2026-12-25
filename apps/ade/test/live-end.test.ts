import { describe, expect, it } from "vitest";

import { distanceFromEnd, standsAtEnd } from "../src/features/conversation/view/live-end";

/** A 600 px view of a 1,000 px conversation, standing `above` its end. */
const standing = (above: number) => ({
  scrollTop: 400 - above,
  scrollHeight: 1000,
  clientHeight: 600,
});

describe("distanceFromEnd", () => {
  it("counts a scroll past the end as the end, not as a scroll up", () => {
    expect(distanceFromEnd(standing(-36))).toBe(0);
    expect(standsAtEnd(standing(-36))).toBe(true);
  });

  it("keeps a fractional rest at the end at the end", () => {
    expect(distanceFromEnd(standing(0.5))).toBe(0.5);
    expect(standsAtEnd(standing(0.5))).toBe(true);
    expect(standsAtEnd(standing(0))).toBe(true);
  });

  it("counts a scroll up from the end by how far it went", () => {
    expect(distanceFromEnd(standing(120))).toBe(120);
    expect(standsAtEnd(standing(5))).toBe(false);
    expect(standsAtEnd(standing(120))).toBe(false);
  });

  it("counts a conversation shorter than its view as standing at its end", () => {
    const short = { scrollTop: 0, scrollHeight: 600, clientHeight: 600 };
    expect(standsAtEnd(short)).toBe(true);
  });
});
