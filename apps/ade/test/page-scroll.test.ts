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
  it("is timed from the first wheel event and ends at rest", () => {
    const run = new PageScrollRun();
    run.wheel({ at: 1000, ...wheel }, 9_000_000);
    run.frame({ at: 1012, ...frame });
    run.wheel({ at: 1016, ...wheel }, 9_000_016);
    expect(run.rest()).toEqual({
      startedAtMs: 9_000_000,
      wheels: [
        { atMs: 0, ...wheel },
        { atMs: 16, ...wheel },
      ],
      frames: [{ atMs: 12, ...frame }],
      uncounted: 0,
    });
    expect(run.rest()).toBeNull();
  });

  it("takes no frame that no wheel event came before, also after a scroll ended", () => {
    const run = new PageScrollRun();
    run.frame({ at: 10, ...frame });
    expect(run.rest()).toBeNull();
    run.wheel({ at: 20, ...wheel }, 1);
    run.rest();
    run.frame({ at: 30, ...frame });
    run.wheel({ at: 40, ...wheel }, 2);
    expect(run.rest()).toMatchObject({ startedAtMs: 2, frames: [] });
  });

  it("counts what is past the most one scroll holds, and starts the next count anew", () => {
    const run = new PageScrollRun();
    for (let at = 0; at < 2050; at += 1) run.wheel({ at, ...wheel }, 1);
    expect(run.rest()).toMatchObject({ uncounted: 2 });
    run.wheel({ at: 3000, ...wheel }, 1);
    expect(run.rest()).toMatchObject({ uncounted: 0 });
  });
});
