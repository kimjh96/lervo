import { describe, expect, it } from "vitest";

import { landedBelow } from "../src/features/conversation/view/landed-below";

describe("landedBelow", () => {
  const items = ["a", "b", "c", "d"].map((itemId) => ({ itemId }));

  it("counts the items newer than the one that was newest when the reader left the end", () => {
    expect(landedBelow(items, "b")).toBe(2);
    expect(landedBelow(items, "d")).toBe(0);
  });

  it("counts none while the reader is at the end or once the window no longer holds that item", () => {
    expect(landedBelow(items, null)).toBe(0);
    expect(landedBelow(items, "z")).toBe(0);
  });
});
