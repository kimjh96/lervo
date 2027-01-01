import { describe, expect, it } from "vitest";

import { endRest } from "../src/features/conversation/view/conversation-list/end-rest";

/** A view shorter than every list here but one. */
const AT_END = { view: 60, live: true };

/** A list of this length whose first row in view starts here, and the row over it. */
const list = (length: number, start: number) => ({
  length,
  rows: [
    { key: "over", start: start - 20 },
    { key: "first", start },
  ],
});

/** A list that showed at the live end with its first row in view here, and how far down it lay. */
function shown(length: number, start: number) {
  const lies = endRest();
  const rest = lies.of({ ...AT_END, ...list(length, start) });
  lies.committed({ length, rest, first: { key: "first", start }, atEnd: true });
  return { lies, rest };
}

/** The part of a pixel a place stands on. */
const part = (place: number) => place - Math.floor(place);

describe("how far down the conversation's list lies (pli_a8ec26c3)", () => {
  it("brings the list's end to the next whole pixel as it shows at the live end", () => {
    const lies = endRest();
    expect(lies.of({ ...AT_END, ...list(2152.5, 2100) })).toBe(0.5);
    expect(lies.of({ ...AT_END, ...list(4749.25, 4700) })).toBe(0.75);
  });

  it("follows the length until the rows at the end have shown", () => {
    const lies = endRest();
    lies.committed({
      length: 2152.5,
      rest: 0.5,
      first: { key: "first", start: 2100 },
      atEnd: false,
    });
    expect(lies.of({ ...AT_END, ...list(2160.25, 2100) })).toBe(0.75);
  });

  it("moves nothing where the list already ends on one, as its rows add up", () => {
    const lies = endRest();
    expect(lies.of({ ...AT_END, ...list(2088, 2040) })).toBe(0);
    expect(lies.of({ ...AT_END, ...list(2088 + 1e-9, 2040) })).toBe(0);
  });

  it("keeps the end where it is as rows land over the view", () => {
    const { lies } = shown(2152.5, 2100);
    expect(lies.of({ ...AT_END, ...list(2152.5 + 24.25, 2100 + 24.25) })).toBe(0.25);
  });

  it("keeps each row in view on its part of a pixel as a message opens under it (pli_3e678b88)", () => {
    const first = 2100.25;
    const { lies, rest } = shown(2152.5, first);
    for (const opened of [3.1, 9.7, 24.65]) {
      const length = 2152.5 + opened;
      const now = lies.of({ ...AT_END, ...list(length, first) });
      expect(part(first + now)).toBeCloseTo(part(first + rest), 6);
      lies.committed({ length, rest: now, first: { key: "first", start: first }, atEnd: true });
    }
  });

  it("ends on a whole pixel again once the row it kept is gone", () => {
    const { lies } = shown(2152.5, 2100);
    const rows = [{ key: "other", start: 8900 }];
    expect(lies.of({ ...AT_END, length: 9000.25, rows })).toBe(0.75);
  });

  it("moves no list that is shorter than its view, which stands at the view's top", () => {
    const lies = endRest();
    expect(lies.of({ ...AT_END, ...list(59.25, 0) })).toBe(0);
    expect(lies.of({ ...AT_END, ...list(60.25, 0) })).toBe(0.75);
  });

  it("stays as it was while the reader is away, and ends on a whole pixel as they come back", () => {
    const { lies, rest } = shown(100.25, 40);
    expect(rest).toBe(0.75);
    const away = lies.of({ ...AT_END, live: false, ...list(180.5, 40) });
    expect(away).toBe(0.75);
    const first = { key: "first", start: 40 };
    lies.committed({ length: 180.5, rest: away, first, atEnd: false });
    expect(lies.of({ ...AT_END, ...list(180.5, 40) })).toBe(0.5);
  });

  it("stays as it was for a reader back at an end that did not move", () => {
    const { lies, rest } = shown(2152.5, 2100.25);
    const first = { key: "first", start: 2100.25 };
    const opened = lies.of({ ...AT_END, ...list(2160.75, 2100.25) });
    lies.committed({ length: 2160.75, rest: opened, first, atEnd: true });
    lies.committed({ length: 2160.75, rest: opened, first, atEnd: false });
    expect(opened).toBe(rest);
    expect(lies.of({ ...AT_END, ...list(2160.75, 2100.25) })).toBe(rest);
  });
});

/** The same view with its reader above the end. */
const AWAY = { ...AT_END, live: false };

/** What a commit laid over that reader. */
const away = (rest: number, start: number) => ({
  length: 9000.5,
  rest,
  first: { key: "first", start },
  atEnd: false,
});

describe("a correction above a reader away from the end (pli_4b5288f7)", () => {
  /** A reader at a whole pixel, over a list that lies `rest` down, whose row read starts at `start`. */
  const reading = (rest: number, start: number, place: number) => {
    const rested = endRest();
    rested.committed(away(rest, start));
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
      const laid = rested.of({ ...AWAY, ...list(9000.5, at) });
      rested.committed(away(laid, at));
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

  it("lies still however often the list grows under them", () => {
    const rested = endRest();
    rested.committed(away(0.75, 40.5));
    for (const length of [9024.65, 9049.3, 9073.95]) {
      const rest = rested.of({ ...AWAY, ...list(length, 40.5) });
      expect(rest).toBe(0.75);
      rested.committed({ ...away(rest, 40.5), length });
    }
  });

  it("counts from where the reader has scrolled since", () => {
    const rested = endRest();
    rested.committed(away(0.5, 100));
    rested.keeps(80);
    rested.pixelFor(97.5);
    rested.committed(away(0, 117.5));
    rested.keeps(60);
    expect(rested.pixelFor(64)).toBe(64);
  });
});
