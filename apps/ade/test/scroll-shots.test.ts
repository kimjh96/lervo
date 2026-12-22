// What `scripts/scroll-shots.mjs` says of painted frames: which moves break a scene's part, and
// that frames which cannot tell are never read as kept.
import { describe, expect, it } from "vitest";

import { judge, together } from "../scripts/scroll-shots.mjs";
import { blank, movement, readShot } from "../scripts/shot-rows.mjs";

type Run = [number, number, number?];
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

  it("places a row taller than the view by the segments down it", () => {
    const before = shot(0, [[-1, 0], [7, 49, 200], [7, 120, 400], [7, 320, 600], [-1, 700]]); // prettier-ignore
    const after = shot(16, [[-1, 0], [7, 49, 200], [7, 90, 400], [7, 290, 600], [-1, 700]]); // prettier-ignore
    expect(movement(before, after)).toBe(-30);
  });

  it("reads a row past the pixels its strip mixed", () => {
    // A hairline fades one pixel of row 1, and a segment's edge mixes one of row 7.
    const cut = shot(0, [[1, 0], [0, 40], [1, 40.5], [2, 80], [3, 200]]); // prettier-ignore
    expect(movement(cut, shot(16, [[1, 0], [2, 50], [3, 170]]))).toBe(-30); // prettier-ignore
    const mixed = shot(0, [[7, 0, 200], [7, 119.5, 9_800], [7, 120, 400], [-1, 700]]); // prettier-ignore
    expect(movement(mixed, shot(16, [[7, 0, 200], [7, 90, 400], [-1, 700]]))).toBe(-30); // prettier-ignore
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

  it("takes a move painted just before the page heard its wheel step", () => {
    const early = [[0, 0], [16.4, 10]]; // prettier-ignore
    expect(judge(part("wheel"), shots(300, 310), SAMPLES, early).verdict).toBe("kept");
    const against = judge(part("wheel"), shots(300, 290), SAMPLES, early);
    expect(against).toMatchObject({ verdict: "broken", strays: 1 });
    const later = [[0, 0], [40, 10]]; // prettier-ignore
    expect(judge(part("wheel"), shots(300, 310), SAMPLES, later).strays).toBe(1);
  });

  it("writes down a stop at a landed page, and breaks a shortfall no stop explains", () => {
    const sent = [[10, 10], [26, 40], [42, 70]]; // prettier-ignore
    const stopped = [300, 0, 0, 900].map((scrollTop, at) => ({
      ...SAMPLES[0],
      at: at * 16,
      scrollTop,
    }));
    const moved = shots(300, 310, 310, 340);
    const read = judge(part("wheel"), moved, stopped, sent);
    expect(read).toMatchObject({
      verdict: "written",
      topStops: 1,
      topStopPx: 70,
      maxTopStopMs: 48,
    });
    expect(judge(part("wheel"), moved, SAMPLES, sent).verdict).toBe("broken");
    // Further than the wheel sent is never a stop.
    expect(judge(part("wheel"), shots(300, 340, 390), stopped, sent).verdict).toBe("broken");
    const kept = { scene: 1, part: "a", owes: "wheel", verdict: "kept" };
    expect(together([kept, read]).verdict).toBe("written");
  });

  it("counts the movement that a part's first shot already shows", () => {
    const moved = [rows(0, 300), rows(16, 310), rows(32, 320)];
    const sent = [[10, 10], [20, 20]]; // prettier-ignore
    const read = judge(part("wheel", { from: 8 }), moved, SAMPLES, sent);
    expect(read).toMatchObject({ verdict: "kept", netPx: 20, sentPx: 20, shots: 2 });
  });

  it("does not call the room under a list shorter than its view blank", () => {
    const short = { at: 0, logTop: 300, logBottom: 800, dockTop: 700, lastBottom: 400 };
    const few = [0, 16].map((at) => shot(at, [[-1, 0], [1, 300], [2, 350], [-1, 400]])); // prettier-ignore
    const verdict = (scrollHeight: number) =>
      judge(part("end"), few, [{ ...short, scrollHeight }], []).verdict;
    expect(verdict(500)).toBe("kept");
    expect(verdict(900)).toBe("broken");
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

  it("ends the list at the dock the shot shows, not at one the page laid out since", () => {
    const DOCK = 215;
    // The dock shrank: the page has it at 700 already, while the shot still shows it at 540.
    const painted = (at: number, dock: number, h = 800) =>
      readShot(shot(at, [[-1, 0], [1, 300], [2, 420], [-1, dock - 20], [DOCK, dock]], h), DOCK); // prettier-ignore
    const read = [painted(0, 540), painted(16, 540)];
    expect(judge(part("shown"), read, SAMPLES, [])).toMatchObject({
      verdict: "kept",
      maxBlankPx: 20,
    });
    // A list that ends far above the dock it is painted with is still blank.
    const left = [0, 16].map((at) => readShot(shot(at, [[1, 300], [-1, 400], [DOCK, 700]]), DOCK)); // prettier-ignore
    expect(judge(part("shown"), left, SAMPLES, [])).toMatchObject({
      verdict: "broken",
      maxBlankPx: 300,
    });
  });

  it("writes down a window that grew before its page was painted", () => {
    const DOCK = 215;
    const at = (when: number, end: number) =>
      readShot(shot(when, [[1, 300], [DOCK, 540], ...(end < 800 ? [[-1, end] as Run] : [])]), DOCK); // prettier-ignore
    const read = judge(part("shown"), [at(0, 640), at(16, 800)], SAMPLES, []);
    expect(read).toMatchObject({ verdict: "written", unpaintedShots: 1, maxUnpaintedPx: 160 });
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
    // The words leave as the rows come: each at half is a crossing, both strong is not.
    expect(broken({ openingOpacity: 0.5, listOpacity: 0.5, rows: 4 })).not.toBe("broken");
    expect(broken({ openingOpacity: 0.8, listOpacity: 1, rows: 4 })).toBe("broken");
  });

  /** A switch at 100 ms from a whole list to one that fades in until 300 ms. */
  const crossing = (last: (at: number) => number = () => 680) =>
    [0, 100, 200, 300, 400].map((at) => ({
      ...SAMPLES[0],
      at,
      rows: 4,
      lastBottom: last(at),
      listOpacity: at < 100 || at >= 300 ? 1 : (at - 100) / 200,
      leaving: at < 100 || at >= 300 ? 0 : 1,
      view: at < 100 ? 1 : 2,
      viewRise: 0,
      listRise: 0,
    }));
  /** Shots 20 ms apart: the old list, misread rows while the two cross, then the new list. */
  const crossed = (after: (at: number) => number) =>
    Array.from({ length: 30 }, (_, step) => step * 20).map((at) =>
      at < 100 ? rows(at, 300) : at < 350 ? rows(at, 300 - (at % 60)) : rows(at, after(at)),
    );
  const opened = part("opened", { to: 600 });

  it("follows no row through a list that fades, but holds it to one place once it is whole", () => {
    const kept = judge(opened, crossed(() => 200), crossing(), []); // prettier-ignore
    expect(kept).toMatchObject({ verdict: "kept", moves: 0, listLeaves: 1 });
    const moved = crossed((at) => (at < 500 ? 200 : 190));
    expect(judge(opened, moved, crossing(), []).verdict).toBe("broken");
  });

  it("breaks a list that moves as it fades in, or goes away after it showed whole", () => {
    const still = crossed(() => 200);
    const slides = crossing((at) => (at === 200 ? 660 : 680));
    expect(judge(opened, still, slides, [])).toMatchObject({ verdict: "broken", fadePx: 20 });
    const flickers = [...crossing(), { ...crossing()[2], at: 450 }, { ...crossing()[4], at: 500 }];
    expect(judge(opened, still, flickers, [])).toMatchObject({ verdict: "broken", listLeaves: 2 });
    // Nothing opens in this part, so its list has no reason to leave at all.
    expect(judge(part("still", { to: 600 }), still, crossing(), []).verdict).toBe("broken");
  });

  it("reads neither the list that left nor an entrance's rise as a move, but does read a jump", () => {
    const still = crossed(() => 200);
    const left = crossing((at) => (at < 100 ? 400 : 680));
    expect(judge(opened, still, left, [])).toMatchObject({ verdict: "kept", fadePx: 0 });
    const rises = crossing((at) => (at === 200 ? 688 : 680)).map((sample) =>
      sample.at === 200 ? { ...sample, viewRise: 4, listRise: 4 } : sample,
    );
    expect(judge(opened, still, rises, [])).toMatchObject({ verdict: "kept", fadePx: 0 });
    // Shown a moment out of place, then hidden, then right: the frames belong to one view.
    const flash = { ...crossing()[2], at: 150, lastBottom: 580 };
    const flashes = [...crossing().slice(0, 2), flash, ...crossing().slice(2)];
    expect(judge(opened, still, flashes, [])).toMatchObject({ verdict: "broken", fadePx: 100 });
  });

  it("breaks a jump button that shows in a frame it may not, though it left again", () => {
    const still = crossed(() => 200);
    const says = (jump: string, ...opacities: number[]) =>
      judge(
        { ...opened, jump },
        still,
        crossing().map((sample, at) => ({ ...sample, jumpOpacity: opacities[at] ?? 0 })),
        [],
      ).verdict;
    expect(says("never", 0, 0, 0, 0, 0)).toBe("kept");
    expect(says("never", 0, 0, 0.6, 0, 0)).toBe("broken");
    expect(says("leaves", 1, 0.6, 0, 0, 0)).toBe("kept");
    expect(says("leaves", 1, 1, 1, 1, 1)).toBe("broken");
    expect(says("shows", 0, 0, 0, 0, 0)).toBe("broken");
    expect(says("shows", 0, 0, 0, 0.5, 1)).toBe("kept");
  });

  it("reads the one row of a list shorter than its view", () => {
    const one = (at: number, top: number) => shot(at, [[-1, 0], [1, top], [-1, top + 60]]); // prettier-ignore
    const short = [{ ...SAMPLES[0], logBottom: 800, scrollHeight: 400, lastBottom: 360 }];
    const read = (...tops: number[]) =>
      judge(part("end"), tops.map((top, at) => one(at * 16, top)), short, []).verdict; // prettier-ignore
    expect(read(300, 300)).toBe("kept");
    expect(read(300, 310)).toBe("broken");
  });

  it("keeps a part only when a run could tell and none broke", () => {
    const run = (verdict: string) => ({ scene: 1, part: "a", owes: "end", verdict });
    expect(together([run("unknown"), run("kept")]).verdict).toBe("kept");
    expect(together([run("kept"), run("broken")]).verdict).toBe("broken");
    expect(together([run("unknown"), run("unknown")]).verdict).toBe("unknown");
  });
});
