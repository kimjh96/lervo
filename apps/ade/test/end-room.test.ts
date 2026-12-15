import { describe, expect, it } from "vitest";

import {
  letGoOnRender,
  roomAtRest,
  roomOnRender,
  roomUnheld,
} from "../src/features/conversation/view/end-room";

const items = (...ids: string[]) => ids.map((itemId) => ({ itemId }));
// Each item's height is its ID's number, so a sum names the items it counts.
const sizeOf = (item: { itemId: string }) => Number(item.itemId.slice(1));
// The room in the render that shows `now` while the reader reads.
const reading = (
  room: number,
  was: readonly { itemId: string }[],
  now: readonly { itemId: string }[],
  size: typeof sizeOf,
) => roomOnRender({ room, was, now, sizeOf: size, following: false });

describe("roomOnRender", () => {
  it("leaves the place of the later items the window lets go in the room", () => {
    expect(reading(1350, items("a1", "a2", "a30", "a400"), items("a1", "a2"), sizeOf)).toBe(
      1350 + 30 + 400,
    );
  });

  it("takes the place of the later items that land from the room", () => {
    expect(reading(1780, items("a1", "a2"), items("a1", "a2", "a30", "a400"), sizeOf)).toBe(
      1780 - 30 - 400,
    );
  });

  it("never takes the room below zero, so what the room cannot take moves the rows", () => {
    expect(reading(100, items("a1"), items("a1", "a300"), sizeOf)).toBe(0);
  });

  it("keeps the room when the newest item stays, whatever changes before it", () => {
    expect(reading(500, items("a1", "a2", "a3"), items("a2", "a3"), sizeOf)).toBe(500);
    expect(reading(500, items("a2", "a3"), items("a0", "a1", "a2", "a3"), sizeOf)).toBe(500);
  });

  it("keeps the room when the window holds another end altogether", () => {
    expect(reading(500, items("a1", "a2"), items("a8", "a9"), sizeOf)).toBe(500);
    expect(reading(500, [], items("a8"), sizeOf)).toBe(500);
  });

  it("gives back exactly what it took when a page lets go and lands again", () => {
    const window = items("a1", "a2", "a30", "a400");
    const dropped = reading(1350, window, items("a1", "a2"), sizeOf);
    expect(reading(dropped, items("a1", "a2"), window, sizeOf)).toBe(1350);
  });

  it("keeps the room while the view follows the live end", () => {
    const window = items("a1", "a2", "a30", "a400");
    expect(
      roomOnRender({ room: 0, was: window, now: items("a1", "a2"), sizeOf, following: true }),
    ).toBe(0);
  });
});

describe("roomUnheld", () => {
  it("keeps every room while the reader scrolls", () => {
    for (const [room, base, near] of [
      [200, 1350, false],
      [13_350, 1350, true],
      [600, 0, true],
    ] as const)
      expect(roomUnheld({ room, base, resting: false, near })).toBe(room);
  });

  it("keeps the place of the pages a window before the live end let go, at rest as well", () => {
    // pli_39f42f88, CI layout check at 9d5430c03: returned to the window's room here, the page's
    // place was given away and the page landed 11,701 px over the reader's scroll.
    expect(roomUnheld({ room: 13_350, base: 1350, resting: true, near: true })).toBe(13_350);
    expect(roomUnheld({ room: 13_350, base: 1350, resting: true, near: false })).toBe(13_350);
  });

  it("grows a room spent below a window's room back to it at rest", () => {
    expect(roomUnheld({ room: 200, base: 1350, resting: true, near: false })).toBe(1350);
  });

  it("returns a room under a window at the live end at rest only within a view", () => {
    expect(roomUnheld({ room: 600, base: 0, resting: true, near: true })).toBe(0);
    expect(roomUnheld({ room: 600, base: 0, resting: true, near: false })).toBe(600);
  });
});

describe("letGoOnRender", () => {
  const counting = (place: number, was: { itemId: string }[], now: { itemId: string }[]) =>
    letGoOnRender({ place, was, now, sizeOf, following: false });

  it("counts the later items the window lets go and takes back those that land", () => {
    const window = items("a1", "a2", "a30", "a400");
    const dropped = counting(0, window, items("a1", "a2"));
    expect(dropped).toBe(30 + 400);
    expect(counting(dropped, items("a1", "a2"), items("a1", "a2", "a30"))).toBe(400);
    expect(counting(400, items("a1", "a2", "a30"), window)).toBe(0);
  });

  it("never counts below zero", () => {
    expect(counting(10, items("a1"), items("a1", "a300"))).toBe(0);
  });

  it("keeps the place when the newest item stays", () => {
    expect(counting(430, items("a1", "a2"), items("a0", "a1", "a2"))).toBe(430);
  });

  it("counts no place while the view follows the live end or the window holds another end", () => {
    const window = items("a1", "a2", "a30");
    expect(
      letGoOnRender({ place: 430, was: window, now: items("a1"), sizeOf, following: true }),
    ).toBe(0);
    expect(counting(430, window, items("a8", "a9"))).toBe(0);
  });
});

describe("roomAtRest", () => {
  it("keeps the place of the later items besides the window's own room", () => {
    expect(roomAtRest({ base: 1350, letGo: 23_680 })).toBe(25_030);
    expect(roomAtRest({ base: 1350, letGo: 0 })).toBe(1350);
  });

  it("keeps no room under a window that holds the live end", () => {
    expect(roomAtRest({ base: 0, letGo: 180 })).toBe(0);
  });
});
