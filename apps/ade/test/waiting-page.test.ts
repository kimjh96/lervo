import { describe, expect, it } from "vitest";

import { pageStep } from "../src/features/conversation/view/waiting-page";

const VIEW = 700;
const FAR = { rests: false, offset: 2000, view: VIEW };
const NEAR = { rests: false, offset: 0, view: VIEW };

/** A page of rows 2 to 11 before the list's first row, 12, the last `measured` of them measured. */
const page = (measured: number, height = 100) => ({
  whole: 2,
  behind: 12,
  heightOf: (at: number) => (at >= 12 - measured ? height : undefined),
});

describe("pageStep", () => {
  it("measures four rows at a time, the nearest to the list first", () => {
    expect(pageStep({ ...page(0), ...FAR })).toEqual({ kind: "measure", rows: [11, 10, 9, 8] });
    expect(pageStep({ ...page(8), ...FAR })).toEqual({ kind: "measure", rows: [3, 2] });
  });

  it("lands a measured page once the scroll rests, or the reader is near the top", () => {
    expect(pageStep({ ...page(10), ...FAR })).toEqual({ kind: "wait" });
    expect(pageStep({ ...page(10), ...FAR, rests: true })).toEqual({ kind: "land", from: 2 });
    expect(pageStep({ ...page(10, 10), ...NEAR })).toEqual({ kind: "land", from: 2 });
  });

  it("lands only measured rows for a reader near the top, once they fill a view", () => {
    expect(pageStep({ ...page(0), ...NEAR })).toEqual({ kind: "measure", rows: [11, 10, 9, 8] });
    expect(pageStep({ ...page(6), ...NEAR })).toEqual({ kind: "measure", rows: [5, 4, 3, 2] });
    expect(pageStep({ ...page(7), ...NEAR })).toEqual({ kind: "land", from: 5 });
  });

  it("measures the rest of a page for a reader away from the top, resting or not", () => {
    const rest = { kind: "measure", rows: [4, 3, 2] };
    expect(pageStep({ ...page(7), ...FAR })).toEqual(rest);
    expect(pageStep({ ...page(7), ...FAR, rests: true })).toEqual(rest);
  });

  it("holds the rows above one that must be measured again", () => {
    const known = { whole: 2, behind: 12, heightOf: (at: number) => (at === 9 ? undefined : 400) };
    expect(pageStep({ ...known, ...NEAR })).toEqual({ kind: "land", from: 10 });
    expect(pageStep({ ...known, ...FAR })).toEqual({ kind: "measure", rows: [9] });
  });
});
