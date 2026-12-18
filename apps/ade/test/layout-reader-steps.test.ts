// A step whose held row strayed carries what changed under it into the pass's strays (pli_f3e5b743).
import { describe, expect, it } from "vitest";

// @ts-expect-error The layout check helpers are a plain script without type declarations.
import { note } from "../scripts/layout-reader-steps.mjs";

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
