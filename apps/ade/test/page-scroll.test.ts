import { describe, expect, it, vi } from "vitest";

import { PageScrollRun } from "../src/features/conversation/model/page-scroll";
import { shellPageScrolls } from "../src/platform/page-scrolls";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const limits = { restMs: 300, most: 5 };
const wheel = { ageMs: 3, delta: -20 };
const frame = {
  paintMs: 4,
  drawMs: 2,
  top: 100,
  written: 0,
  list: 5000,
  rowsBefore: 0,
  rowsAfter: 0,
  mounted: 1,
};

describe("what the page did during a scroll", () => {
  it("is timed from the first wheel event and ends when told to", () => {
    const run = new PageScrollRun(limits);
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
    const run = new PageScrollRun(limits);
    run.frame({ at: 10, ...frame });
    expect(run.end()).toBeNull();
    run.wheel({ at: 20, ...wheel }, 1);
    run.end();
    run.frame({ at: 30, ...frame });
    run.wheel({ at: 40, ...wheel }, 2);
    expect(run.end()).toMatchObject({ startedAtMs: 2, frames: [] });
  });

  it("ends once the wheel rested as long as it was told, while the list goes on growing", () => {
    const run = new PageScrollRun(limits);
    run.wheel({ at: 0, ...wheel }, 1);
    run.wheel({ at: 100, ...wheel }, 101);
    expect(run.frame({ at: 390, ...frame })).toBeNull();
    expect(run.turning).toBe(true);
    expect(run.frame({ at: 400, ...frame, list: 5020 })).toMatchObject({
      startedAtMs: 1,
      frames: [{ atMs: 390 }, { atMs: 400 }],
    });
    expect(run.turning).toBe(false);
    expect(run.frame({ at: 410, ...frame, list: 5040 })).toBeNull();
    run.wheel({ at: 40_000, ...wheel }, 40_001);
    expect(run.frame({ at: 40_300, ...frame })).toMatchObject({
      startedAtMs: 40_001,
      frames: [{ atMs: 300 }],
      uncounted: 0,
    });
  });

  it("counts what is past the most one scroll holds, and starts the next count anew", () => {
    const run = new PageScrollRun(limits);
    for (let at = 0; at < 7; at += 1) run.wheel({ at, ...wheel }, 1);
    expect(run.end()).toMatchObject({ uncounted: 2 });
    run.wheel({ at: 3000, ...wheel }, 1);
    expect(run.end()).toMatchObject({ uncounted: 0 });
  });
});

describe("the limits of a scroll's record", () => {
  it("are the shell's own", async () => {
    invoke.mockResolvedValueOnce(limits);
    expect(await shellPageScrolls().limits()).toEqual(limits);
    expect(invoke).toHaveBeenCalledWith("page_scroll_limits");
  });

  it("are none, with a warning, when the shell gives none", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    invoke.mockRejectedValueOnce("gone");
    expect(await shellPageScrolls().limits()).toBeNull();
    expect(warned).toHaveBeenCalledWith("page_scroll_limits", "gone");
    warned.mockRestore();
  });
});
