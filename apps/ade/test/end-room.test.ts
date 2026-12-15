import { describe, expect, it } from "vitest";

import {
  landsWhole,
  letGoOnRender,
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

  it("keeps a room below zero for a change before the newest item, and adds a page let go", () => {
    expect(reading(-68, items("a2", "a3"), items("a0", "a1", "a2", "a3"), sizeOf)).toBe(-68);
    expect(reading(-68, items("a1", "a2", "a30", "a400"), items("a1", "a2"), sizeOf)).toBe(
      -68 + 30 + 400,
    );
    expect(reading(-68, items("a1"), items("a1", "a300"), sizeOf)).toBe(0);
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
    for (const [room, base] of [
      [200, 1350],
      [13_350, 1350],
      [600, 0],
    ] as const)
      expect(roomUnheld({ room, base, resting: false })).toBe(room);
  });

  it("keeps the place of the pages a window before the live end let go, at rest as well", () => {
    // pli_39f42f88, CI layout check at 9d5430c03: returned to the window's room here, the page's
    // place was given away and the page landed 11,701 px over the reader's scroll.
    expect(roomUnheld({ room: 13_350, base: 1350, resting: true })).toBe(13_350);
  });

  it("grows a room spent below the let-go place back to it at rest", () => {
    expect(roomUnheld({ room: 200, base: 1350, resting: true })).toBe(1350);
  });

  it("returns a room under a window at the live end at rest, wherever it lies", () => {
    // Bora on #1678 at 481955571: kept at rest until it came within a view, it returned in the
    // middle of the reader's scroll.
    expect(roomUnheld({ room: 600, base: 0, resting: true })).toBe(0);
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

describe("landsWhole", () => {
  const window = items("a1", "a2");

  it("takes a page whose items' heights the room holds", () => {
    const now = items("a1", "a2", "a3", "a4");
    expect(landsWhole({ room: 7, keeps: true, was: window, now, sizeOf })).toBe(true);
    expect(landsWhole({ room: 6.5, keeps: true, was: window, now, sizeOf })).toBe(false);
  });

  it("takes every page the window lets go, and every change that keeps the newest item", () => {
    expect(landsWhole({ room: 0, keeps: true, was: window, now: items("a1"), sizeOf })).toBe(true);
    expect(landsWhole({ room: 0, keeps: true, was: window, now: items("a0", "a2"), sizeOf })).toBe(
      true,
    );
  });

  it("waits with a page that leaves room under a window that keeps no place after it", () => {
    const now = items("a1", "a2", "a3", "a4");
    expect(landsWhole({ room: 7.5, keeps: false, was: window, now, sizeOf })).toBe(true);
    expect(landsWhole({ room: 8, keeps: false, was: window, now, sizeOf })).toBe(false);
    expect(landsWhole({ room: 8, keeps: true, was: window, now, sizeOf })).toBe(true);
  });

  it("takes a change that leaves a room below zero no lower, and waits with a page that lands", () => {
    expect(
      landsWhole({ room: -68, keeps: false, was: window, now: items("a0", "a1", "a2"), sizeOf }),
    ).toBe(true);
    expect(landsWhole({ room: -68, keeps: true, was: window, now: items("a1"), sizeOf })).toBe(
      true,
    );
    expect(
      landsWhole({ room: -68, keeps: false, was: window, now: items("a1", "a2", "a3"), sizeOf }),
    ).toBe(false);
  });

  it("takes a window that holds another end altogether, which no room keeps a place for", () => {
    expect(landsWhole({ room: 0, keeps: true, was: window, now: items("a8", "a9"), sizeOf })).toBe(
      true,
    );
  });
});
