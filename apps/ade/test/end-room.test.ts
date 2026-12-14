import { describe, expect, it } from "vitest";

import { roomAfterEnd } from "../src/features/conversation/view/end-room";

const items = (...ids: string[]) => ids.map((itemId) => ({ itemId }));
// Each item's height is its ID's number, so a sum names the items it counts.
const sizeOf = (item: { itemId: string }) => Number(item.itemId.slice(1));

describe("roomAfterEnd", () => {
  it("leaves the place of the later items the window lets go in the room", () => {
    expect(roomAfterEnd(1350, items("a1", "a2", "a30", "a400"), items("a1", "a2"), sizeOf)).toBe(
      1350 + 30 + 400,
    );
  });

  it("takes the place of the later items that land from the room", () => {
    expect(roomAfterEnd(1780, items("a1", "a2"), items("a1", "a2", "a30", "a400"), sizeOf)).toBe(
      1780 - 30 - 400,
    );
  });

  it("never takes the room below zero, so what the room cannot take moves the rows", () => {
    expect(roomAfterEnd(100, items("a1"), items("a1", "a300"), sizeOf)).toBe(0);
  });

  it("keeps the room when the newest item stays, whatever changes before it", () => {
    expect(roomAfterEnd(500, items("a1", "a2", "a3"), items("a2", "a3"), sizeOf)).toBe(500);
    expect(roomAfterEnd(500, items("a2", "a3"), items("a0", "a1", "a2", "a3"), sizeOf)).toBe(500);
  });

  it("keeps the room when the window holds another end altogether", () => {
    expect(roomAfterEnd(500, items("a1", "a2"), items("a8", "a9"), sizeOf)).toBe(500);
    expect(roomAfterEnd(500, [], items("a8"), sizeOf)).toBe(500);
  });

  it("gives back exactly what it took when a page lets go and lands again", () => {
    const window = items("a1", "a2", "a30", "a400");
    const dropped = roomAfterEnd(1350, window, items("a1", "a2"), sizeOf);
    expect(roomAfterEnd(dropped, items("a1", "a2"), window, sizeOf)).toBe(1350);
  });
});
