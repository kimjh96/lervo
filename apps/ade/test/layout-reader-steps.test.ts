// A step whose held row strayed carries what changed under it into the pass's strays and landings
// (pli_f3e5b743).
import { describe, expect, it } from "vitest";

// @ts-expect-error The layout check helpers are a plain script without type declarations.
import { note, scrollDown } from "../scripts/layout-reader-steps.mjs";

const found = () => ({ strays: [], writes: [], rests: [] });

const below = [{ part: "row 4", kind: "agent_message", from: 351.8, to: 388.8 }];

describe("note", () => {
  it("puts what changed below the held row on a stray", () => {
    const into = found();
    note(
      7,
      { kept: true, moved: 23.04, scrolled: 60, fromEnd: 812.4, windowEnd: 41, below, writes: 0 },
      into,
    );
    expect(into.strays).toEqual([
      { step: 7, moved: 23, scrolled: 60, fromEnd: 812, windowEnd: 41, below },
    ]);
  });

  it("notes no stray for a held row that moved by the scroll", () => {
    const into = found();
    note(
      7,
      { kept: true, moved: 60.4, scrolled: 60, fromEnd: 0, windowEnd: 41, below: [], writes: 0 },
      into,
    );
    expect(into.strays).toEqual([]);
  });
});

/** The held row's shape: the row below it at `height`. */
const shape = (height: number) => [["row 4", { kind: "agent_message", height }]];

/**
 * A wheel step's read in the page below the live end, with no later page landed: the held row's
 * shape before the step and in its painted frame, the row below it grown by `grew`, and the rest
 * as `read` gives it.
 */
const step = (read: Record<string, unknown>, grew = 0) => ({
  kept: true,
  moved: -60,
  left: null,
  scrolled: -60,
  fromStart: 4000,
  fromEnd: 900,
  live: false,
  windowEnd: 40,
  laterLanded: 0,
  holdsLiveEnd: false,
  ended: false,
  wrote: [],
  took: 16,
  rested: false,
  shapes: { from: shape(351.8), to: shape(351.8 + grew) },
  ...read,
});

/**
 * A page whose wheel steps read `reads` in turn: the watchers' installs pass no argument, and only
 * a step's evaluate is handed the step and the rest.
 */
const pageStepping = (reads: Record<string, unknown>[]) => {
  let next = 0;
  return {
    evaluate: (_run: unknown, argument?: unknown) =>
      Promise.resolve(typeof argument === "object" ? reads[next++] : undefined),
  };
};

describe("scrollDown", () => {
  it("puts what changed below the held row on the landing of a later page", async () => {
    const page = pageStepping([
      step({}),
      step({ moved: -23, laterLanded: 1, windowEnd: 48 }, 37),
      step({ live: true }),
    ]);
    const pass = await scrollDown(page, { open: false });
    expect(pass.landings).toEqual([{ step: 1, moved: 37, left: null, scrolled: -60, below }]);
  });
});
