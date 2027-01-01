import { describe, expect, it } from "vitest";

import { endRest } from "../src/features/conversation/view/conversation-list/end-rest";

/** A view shorter than every list here but one. */
const VIEW = 60;

describe("where the conversation's list ends (pli_a8ec26c3)", () => {
  it("brings the list's end to the next whole pixel at the live end", () => {
    const rest = endRest();
    expect(2152.5 + rest(2152.5, VIEW, true)).toBe(2153);
    expect(4749.25 + rest(4749.25, VIEW, true)).toBe(4750);
  });

  it("moves nothing where the list already ends on one, as its rows add up", () => {
    const rest = endRest();
    expect(rest(2088, VIEW, true)).toBe(0);
    expect(rest(2088 + 1e-9, VIEW, true)).toBe(0);
  });

  it("moves no list that is shorter than its view, which stands at the view's top", () => {
    const rest = endRest();
    expect(rest(59.25, VIEW, true)).toBe(0);
    expect(rest(60.25, VIEW, true)).toBe(0.75);
  });

  it("stays as it was while the reader is away from the live end", () => {
    const rest = endRest();
    rest(100.25, VIEW, true);
    expect(rest(180.5, VIEW, false)).toBe(0.75);
    expect(rest(180.5, VIEW, true)).toBe(0.5);
  });
});
