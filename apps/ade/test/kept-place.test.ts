import { describe, expect, it } from "vitest";

import { keptPlace } from "../src/features/conversation/view/kept-place";

// A reader whose chosen scroll stands in the list's range, which starts at `top`.
const inRange = { chosen: -4000, now: -4000, top: -20000 };

describe("keptPlace", () => {
  it("takes a change below a scrolling reader back in the room and writes no scroll", () => {
    expect(
      keptPlace({ room: 900, base: 900, moved: -300, resting: false, scroll: inRange }),
    ).toEqual({ step: "absorb", room: 600, to: null });
    expect(
      keptPlace({ room: 900, base: 900, moved: 250, resting: false, scroll: inRange }),
    ).toEqual({ step: "absorb", room: 1150, to: null });
  });

  it("takes back only as much as the room holds while the reader scrolls", () => {
    expect(
      keptPlace({ room: 200, base: 900, moved: -500, resting: false, scroll: inRange }),
    ).toEqual({ step: "absorb", room: 0, to: null });
  });

  it("returns the room to the window's room first once the reader rests", () => {
    expect(keptPlace({ room: 600, base: 900, moved: -40, resting: true, scroll: inRange })).toEqual(
      { step: "return", room: 900, to: null },
    );
    expect(keptPlace({ room: 600, base: 0, moved: 0, resting: true, scroll: inRange })).toEqual({
      step: "return",
      room: 0,
      to: null,
    });
  });

  it("writes one scroll for the whole move once the room is the window's room", () => {
    expect(
      keptPlace({ room: 900, base: 900, moved: -340, resting: true, scroll: inRange }),
    ).toEqual({ step: "write", room: 900, to: -4340 });
    expect(keptPlace({ room: 0, base: 0, moved: 0, resting: true, scroll: inRange })).toEqual({
      step: "write",
      room: 0,
      to: null,
    });
  });

  it("counts the write from the reader's scroll when the browser pulled it into a shrunk list", () => {
    // pli_39f42f88: the list shrank by 22,665.84 px below a reader at its start, the browser pulled
    // the scroll from -79,073 to -56,407, and a write counted from there moved the row 22,666 px.
    const pulled = { chosen: -79073, now: -56407, top: -56406.84375 };
    expect(
      keptPlace({ room: 900, base: 900, moved: 22665.84375, resting: true, scroll: pulled }),
    ).toEqual({ step: "write", room: 899.84375, to: null });
  });

  it("keeps a pulled reader's row at once, even while they scroll", () => {
    const pulled = { chosen: -30000, now: -20000, top: -20000 };
    expect(
      keptPlace({ room: 900, base: 900, moved: 9000, resting: false, scroll: pulled }),
    ).toEqual({ step: "write", room: 900, to: -21000 });
    expect(
      keptPlace({ room: 1500, base: 900, moved: 9000, resting: false, scroll: pulled }),
    ).toEqual({ step: "return", room: 900, to: null });
  });

  it("keeps the part of a move under a pixel in the room, since the scroll moves in whole pixels", () => {
    // The row moved up 340.25 px; the write takes back 340, and a room 0.25 px smaller the rest.
    expect(
      keptPlace({ room: 900, base: 900, moved: -340.25, resting: true, scroll: inRange }),
    ).toEqual({ step: "write", room: 899.75, to: -4340 });
    // The next write folds that part in with its own move.
    expect(
      keptPlace({ room: 899.75, base: 900, moved: 10.5, resting: true, scroll: inRange }),
    ).toEqual({ step: "write", room: 900.25, to: -3990 });
    expect(
      keptPlace({ room: 899.75, base: 900, moved: 0.25, resting: true, scroll: inRange }),
    ).toEqual({ step: "write", room: 899.75, to: null });
  });

  it("never leaves a room below zero, which the list cannot show", () => {
    // A window at the live end keeps no room; a move under a pixel either way stays above zero.
    for (const moved of [-0.46875, 0.53125, -36.640625, 36.640625]) {
      const kept = keptPlace({ room: 0, base: 0, moved, resting: true, scroll: inRange });
      expect(kept.room).toBeGreaterThanOrEqual(0);
      expect(kept.room).toBeLessThan(1);
      expect((kept.to ?? inRange.now) + kept.room).toBe(inRange.now + moved);
    }
  });
});
