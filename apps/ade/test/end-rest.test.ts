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
