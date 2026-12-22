// What `scripts/scroll-shots.mjs` says of painted frames: which moves break a scene's part, and
// that frames which cannot tell are never read as kept.
import { describe, expect, it } from "vitest";

import { blank, judge, movement, together } from "../scripts/scroll-shots.mjs";

type Run = [number, number];
const shot = (at: number, runs: Run[], h = 800) => ({ at, h, runs });
/** Rows 1 to 4, 100 px each, the first of them starting at `top`, above the dock at 700. */
const rows = (at: number, top: number) =>
  shot(at, [
    [-1, 0],
    [1, top],
    [2, top + 100],
    [3, top + 200],
    [4, top + 300],
    [-1, 700],
  ]);
const SAMPLES = [{ at: 0, logTop: 300, dockTop: 700 }];
const part = (owes: string, more = {}) => ({
  scene: 1,
  part: "a",
  owes,
  from: 0,
  to: 2_000,
  ...more,
});
const shots = (...tops: number[]) => tops.map((top, at) => rows(at * 16, top));

describe("scroll shots", () => {
  it("reads a cut row only at the edge that is its own", () => {
    // Row 1 is cut at the top, so its top stays at 0 while it leaves.
    const before = shot(0, [[1, 0], [2, 80], [3, 200]]); // prettier-ignore
    const after = shot(16, [[1, 0], [2, 50], [3, 170]]); // prettier-ignore
    expect(movement(before, after)).toBe(-30);
    expect(movement(before, shot(16, [[9, 0], [8, 80]]))).toBeNull(); // prettier-ignore
  });

  it("measures the tallest stretch without a row inside the list", () => {
    expect(blank(rows(0, 320), 300, 700)).toBe(20);
    expect(blank(shot(0, [[-1, 0]]), 300, 700)).toBe(400);
  });

  it("breaks an end whose rows go further up and come back", () => {
    expect(judge(part("end"), shots(300, 280, 260), SAMPLES, []).verdict).toBe("kept");
    const twitch = judge(part("end"), shots(300, 144, 260), SAMPLES, []);
    expect(twitch).toMatchObject({ verdict: "broken", downs: 1, maxDownPx: 116 });
  });

  it("breaks a still part that drifts, and a wheel part that moves on its own", () => {
    expect(judge(part("still"), shots(300, 300, 297), SAMPLES, []).verdict).toBe("broken");
    const wheel = [[1, 10]];
    expect(judge(part("wheel"), shots(300, 310), SAMPLES, wheel).verdict).toBe("kept");
    expect(judge(part("wheel"), shots(300, 310, 306), SAMPLES, wheel)).toMatchObject({
      verdict: "broken",
      strays: 1,
    });
  });

  it("says unknown when the shots cannot tell", () => {
    expect(judge(part("still"), [], SAMPLES, []).verdict).toBe("unknown");
    const apart = [rows(0, 300), rows(500, 300)];
    expect(judge(part("still"), apart, SAMPLES, [])).toMatchObject({ verdict: "unknown", gaps: 1 });
  });

  it("breaks a list that shows no rows", () => {
    const flash = [rows(0, 300), shot(16, [[-1, 0]]), rows(32, 300)];
    expect(judge(part("shown"), flash, SAMPLES, []).verdict).toBe("broken");
  });

  it("does not call a row that fades in a blank, but does call a flash before whole rows one", () => {
    const before = shot(0, [[1, 300], [-1, 400], [-1, 700]]); // prettier-ignore
    const fading = shot(16, [[1, 300], [0, 400], [-1, 700]]); // prettier-ignore
    const whole = shot(16, [[1, 300], [2, 400], [-1, 700]]); // prettier-ignore
    expect(blank(fading, 300, 700)).toBe(0);
    expect(blank(before, 300, 700, [fading])).toBe(0);
    expect(blank(before, 300, 700, [whole])).toBe(300);
  });

  it("holds an opened conversation to its first rows' place", () => {
    const empty = shot(0, [[-1, 0]]);
    const unlisted = [
      { at: 0, logTop: Number.NaN },
      { ...SAMPLES[0], at: 10 },
    ];
    const opens = (...tops: number[]) => [empty, ...tops.map((top, at) => rows(16 + at * 16, top))];
    expect(judge(part("opened"), opens(300, 300), unlisted, []).verdict).toBe("kept");
    expect(judge(part("opened"), opens(300, 280), unlisted, []).verdict).toBe("broken");
  });

  it("breaks a covered last row, an uncentered jump, and opening text over rows", () => {
    const broken = (more: object) =>
      judge(part("end"), shots(300, 300), [{ ...SAMPLES[0], ...more }], []).verdict;
    expect(broken({ lastBottom: 680 })).toBe("kept");
    expect(broken({ lastBottom: 710 })).toBe("broken");
    expect(broken({ jumpOpacity: 0.5, jumpOffCenter: -8 })).toBe("broken");
    expect(broken({ opening: 1, rows: 4 })).toBe("broken");
  });

  it("keeps a part only when a run could tell and none broke", () => {
    const run = (verdict: string) => ({ scene: 1, part: "a", owes: "end", verdict });
    expect(together([run("unknown"), run("kept")]).verdict).toBe("kept");
    expect(together([run("kept"), run("broken")]).verdict).toBe("broken");
    expect(together([run("unknown"), run("unknown")]).verdict).toBe("unknown");
  });
});
