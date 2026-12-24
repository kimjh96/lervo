import { describe, expect, it } from "vitest";

import { PageScrollRun } from "../src/features/conversation/model/page-scroll";

const wheel = { ageMs: 3, delta: -20 };
const frame = {
  paintMs: 4,
  top: 100,
  written: 0,
  list: 5000,
  rowsBefore: 0,
  rowsAfter: 0,
  mounted: 1,
};

describe("what the page did during a scroll", () => {
  it("is timed from the first wheel event and ends when told to", () => {
    const run = new PageScrollRun();
    run.wheel({ at: 1000, ...wheel }, 9_000_000);
    run.frame({ at: 1012, ...frame });
    run.wheel({ at: 1016, ...wheel }, 9_000_016);
    expect(run.end()).toEqual({
      startedAtMs: 9_000_000,
      wheels: [
        { atMs: 0, ...wheel },
        { atMs: 16, ...wheel },
      ],
      frames: [{ atMs: 12, ...frame }],
      uncounted: 0,
    });
    expect(run.end()).toBeNull();
  });

  it("takes no frame that no wheel event came before, also after a scroll ended", () => {
    const run = new PageScrollRun();
    run.frame({ at: 10, ...frame });
    expect(run.end()).toBeNull();
    run.wheel({ at: 20, ...wheel }, 1);
    run.end();
    run.frame({ at: 30, ...frame });
    run.wheel({ at: 40, ...wheel }, 2);
    expect(run.end()).toMatchObject({ startedAtMs: 2, frames: [] });
  });

  it("ends 400 ms after the last wheel event, while the list goes on growing", () => {
    const run = new PageScrollRun();
    run.wheel({ at: 0, ...wheel }, 1);
    run.wheel({ at: 100, ...wheel }, 101);
    expect(run.frame({ at: 490, ...frame })).toBeNull();
    expect(run.turning).toBe(true);
    expect(run.frame({ at: 500, ...frame, list: 5020 })).toMatchObject({
      startedAtMs: 1,
      frames: [{ atMs: 490 }, { atMs: 500 }],
    });
    expect(run.turning).toBe(false);
    expect(run.frame({ at: 510, ...frame, list: 5040 })).toBeNull();
    run.wheel({ at: 40_000, ...wheel }, 40_001);
    expect(run.frame({ at: 40_400, ...frame })).toMatchObject({
      startedAtMs: 40_001,
      frames: [{ atMs: 400 }],
      uncounted: 0,
    });
  });

  it("counts what is past the most one scroll holds, and starts the next count anew", () => {
    const run = new PageScrollRun();
    for (let at = 0; at < 2050; at += 1) run.wheel({ at, ...wheel }, 1);
    expect(run.end()).toMatchObject({ uncounted: 2 });
    run.wheel({ at: 3000, ...wheel }, 1);
    expect(run.end()).toMatchObject({ uncounted: 0 });
  });
});
