import { describe, expect, it } from "vitest";

import { endRest } from "../src/features/conversation/view/conversation-list/end-rest";

/** A view shorter than every list here but one. */
const VIEW = 60;

/** A list of that length, of whose rows `start` tells where the one the reader reads starts. */
const list = (length: number, live: boolean, start?: number) => ({
  length,
  view: VIEW,
  live,
  rows: start === undefined ? [] : [{ key: "read", start }],
});

describe("where the conversation's list ends (pli_a8ec26c3)", () => {
  it("brings the list's end to the next whole pixel at the live end", () => {
    const rested = endRest();
    expect(2152.5 + rested.of(list(2152.5, true))).toBe(2153);
    expect(4749.25 + rested.of(list(4749.25, true))).toBe(4750);
  });

  it("moves nothing where the list already ends on one, as its rows add up", () => {
    const rested = endRest();
    expect(rested.of(list(2088, true))).toBe(0);
    expect(rested.of(list(2088 + 1e-9, true))).toBe(0);
  });

  it("moves no list that is shorter than its view, which stands at the view's top", () => {
    const rested = endRest();
    expect(rested.of(list(59.25, true))).toBe(0);
    expect(rested.of(list(60.25, true))).toBe(0.75);
  });

  it("stays as it was away from the live end while only what lies under the reader grows", () => {
    const rested = endRest();
    rested.committed(0.75, { key: "read", start: 40.5 });
    expect(rested.of(list(180.5, false, 40.5))).toBe(0.75);
    expect(rested.of(list(180.5, true, 40.5))).toBe(0.5);
  });
});

describe("a correction above a reader away from the end (pli_4b5288f7)", () => {
  /** A reader at a whole pixel, over a list that lies `rest` down, whose row read starts at `start`. */
  const reading = (rest: number, start: number, place: number) => {
    const rested = endRest();
    rested.committed(rest, { key: "read", start });
    rested.keeps(place);
    /** What lands above by each of `grown`, written one by one and laid in one commit. */
    const lands = (...grown: readonly number[]) => {
      let kept = place;
      let stands = place;
      let at = start;
      for (const by of grown) {
        kept += by;
        at += by;
        stands = rested.pixelFor(kept);
      }
      const laid = rested.of(list(9000.5, false, at));
      rested.committed(laid, { key: "read", start: at });
      // The virtualizer keeps the place it asked for, and a scroll then tells it nothing new.
      rested.keeps(kept);
      place = kept;
      start = at;
      return { stands, seen: at + laid - stands };
    };
    return { lands, seen: start + rest - place };
  };

  it("keeps the row read where it is, on whole pixels of scroll", () => {
    const { lands, seen } = reading(0.25, 40.5, 30);
    for (const by of [615.8125, 709.640625, 664.71875, -12.3, 0.4]) {
      const after = lands(by);
      expect(Number.isInteger(after.stands)).toBe(true);
      expect(after.seen).toBeCloseTo(seen, 2);
    }
  });

  it("keeps it where several corrections go into one commit", () => {
    const { lands, seen } = reading(0.9, 40, 30);
    expect(lands(17.5, 17.5, 23.2).seen).toBeCloseTo(seen, 2);
    expect(lands(0.6, 0.6).seen).toBeCloseTo(seen, 2);
  });

  it("counts from where the reader has scrolled since", () => {
    const rested = endRest();
    rested.committed(0.5, { key: "read", start: 100 });
    rested.keeps(80);
    rested.pixelFor(97.5);
    rested.committed(0, { key: "read", start: 117.5 });
    rested.keeps(60);
    expect(rested.pixelFor(64)).toBe(64);
  });
});
