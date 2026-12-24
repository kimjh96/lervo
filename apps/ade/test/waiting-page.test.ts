import { describe, expect, it } from "vitest";

import { pageStep } from "../src/features/conversation/view/waiting-page";

const FAR = { rests: false, above: 40 };
const TOP = { rests: false, above: 0 };

/** A page of rows 2 to 11 before the list's first row, 12, the last `measured` of them measured. */
const page = (measured: number) => ({
  start: 2,
  behind: 12,
  heightOf: (at: number) => (at >= 12 - measured ? 100 : undefined),
});

describe("pageStep", () => {
  it("measures four rows at a time, the nearest to the list first", () => {
    expect(pageStep({ ...page(0), ...FAR })).toEqual({ kind: "measure", rows: [11, 10, 9, 8] });
    expect(pageStep({ ...page(8), ...FAR })).toEqual({ kind: "measure", rows: [3, 2] });
  });

  it("lands a measured page whole once the scroll rests", () => {
    expect(pageStep({ ...page(10), ...FAR })).toEqual({ kind: "wait" });
    expect(pageStep({ ...page(10), ...FAR, rests: true })).toEqual({ kind: "land", from: 2 });
    expect(pageStep({ ...page(10), ...TOP, rests: true })).toEqual({ kind: "land", from: 2 });
  });

  it("lands only measured rows for a reader at the top", () => {
    expect(pageStep({ ...page(0), ...TOP })).toEqual({ kind: "measure", rows: [11, 10, 9, 8] });
    expect(pageStep({ ...page(4), ...TOP })).toEqual({ kind: "land", from: 8 });
  });

  it("lands no more rows than leave eight above the view, those that mount past its edge", () => {
    expect(pageStep({ ...page(10), ...TOP })).toEqual({ kind: "land", from: 4 });
    expect(pageStep({ ...page(10), ...TOP, above: 5 })).toEqual({ kind: "land", from: 9 });
    expect(pageStep({ ...page(10), ...TOP, above: 8 })).toEqual({ kind: "wait" });
    expect(pageStep({ ...page(9), ...TOP, above: 8 })).toEqual({ kind: "measure", rows: [2] });
  });

  it("measures the rest of a page for a reader away from the top, resting or not", () => {
    const rest = { kind: "measure", rows: [4, 3, 2] };
    expect(pageStep({ ...page(7), ...FAR })).toEqual(rest);
    expect(pageStep({ ...page(7), ...FAR, rests: true })).toEqual(rest);
  });

  it("holds the rows above one that must be measured again", () => {
    const known = { start: 2, behind: 12, heightOf: (at: number) => (at === 9 ? undefined : 100) };
    expect(pageStep({ ...known, ...TOP })).toEqual({ kind: "land", from: 10 });
    expect(pageStep({ ...known, ...FAR })).toEqual({ kind: "measure", rows: [9] });
  });
});
