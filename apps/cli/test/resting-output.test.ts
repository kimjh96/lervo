import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  boundRestingOutput,
  type OutputPlace,
  type RestingOutputPort,
} from "../src/resting-output.js";
import { RestingOutputPasses } from "../src/resting-output-passes.js";

const LIMITS = { boundBytes: 100, restMs: 10 };
const NOW = 1000;

interface Held {
  usedAt?: number;
  written?: number;
  outputs: Record<string, number>;
}

/** Places by name, each with the bytes of its marked directories. */
function host(held: Record<string, Held>, changes: Partial<RestingOutputPort> = {}) {
  const cleared: string[] = [];
  const port: RestingOutputPort = {
    places: async () => ({
      places: Object.entries(held).map(([worktree, { usedAt = 0 }]) => ({
        worktree,
        worktrees: [worktree],
        usedAt,
      })),
      unread: 0,
    }),
    processes: async () => () => false,
    look: async ({ worktree }: OutputPlace) => ({
      usedAt: held[worktree]!.written ?? 0,
      marked: Object.keys(held[worktree]!.outputs).map((path) => ({ worktree, path })),
    }),
    measure: async ({ worktree, path }) => held[worktree]!.outputs[path]!,
    clear: async ({ worktree, path }) => {
      cleared.push(`${worktree}/${path}`);
    },
    now: () => NOW,
    ...changes,
  };
  return { port, cleared };
}

const NONE = { cleared: 0, inUse: 0, recent: 0, unread: 0, failed: 0, restsAt: null };

describe("bounding what tools can make again in resting places (ADR-0888)", () => {
  it("clears nothing within the bound", async () => {
    const { port, cleared } = host({ a: { outputs: { x: 60 } }, b: { outputs: { x: 40 } } });
    expect(await boundRestingOutput(port, LIMITS)).toEqual({ ...NONE, before: 100, after: 100 });
    expect(cleared).toEqual([]);
  });

  it("clears the longest at rest first, its largest directory first, and stops at the bound", async () => {
    const { port, cleared } = host({
      newer: { usedAt: 50, outputs: { x: 90 } },
      older: { usedAt: 20, outputs: { small: 5, large: 60, middle: 10 } },
    });
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 165,
      after: 95,
      cleared: 2,
    });
    expect(cleared).toEqual(["older/large", "older/middle"]);
  });

  it("neither counts nor clears a place in use or used within the rest time", async () => {
    const { port, cleared } = host(
      {
        working: { outputs: { x: 500 } },
        prepared: { usedAt: NOW - 5, outputs: { x: 500 } },
        written: { written: NOW - 5, outputs: { x: 500 } },
      },
      { processes: async () => (worktree) => worktree === "working" },
    );
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 0,
      after: 0,
      inUse: 1,
      recent: 2,
      restsAt: NOW - 5 + LIMITS.restMs,
    });
    expect(cleared).toEqual([]);
  });

  it.each([
    ["what prepared it", { a: { usedAt: NOW - 3 }, b: { usedAt: NOW - 8 } }, NOW - 8],
    ["what was written in it", { a: { written: NOW - 3 }, b: { written: NOW - 8 } }, NOW - 8],
    ["now, for a time ahead of the clock", { a: { usedAt: NOW + 1_000_000 } }, NOW],
  ])("says when the first recent place can have rested, by %s", async (_, held, usedAt) => {
    const { port } = host(
      Object.fromEntries(
        Object.entries(held).map(([name, use]) => [name, { ...use, outputs: {} }]),
      ),
    );
    expect((await boundRestingOutput(port, LIMITS)).restsAt).toBe(usedAt + LIMITS.restMs);
  });

  it("stops in a place where a process starts to work before the next directory goes", async () => {
    let readings = 0;
    const { port, cleared } = host(
      { a: { usedAt: 1, outputs: { x: 300, y: 200 } } },
      // The first reading finds the places, the second precedes the first directory.
      { processes: async () => () => ++readings > 2 },
    );
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 500,
      after: 0,
      cleared: 1,
      inUse: 1,
    });
    expect(cleared).toEqual(["a/x"]);
  });

  it("clears nothing of a place something wrote in, or whose processes do not read, since", async () => {
    let looks = 0;
    const wrote = host(
      { a: { outputs: { x: 500 } } },
      { look: async () => ({ usedAt: looks++, marked: [{ worktree: "a", path: "x" }] }) },
    );
    expect((await boundRestingOutput(wrote.port, LIMITS)).inUse).toBe(1);
    let readings = 0;
    const blind = host(
      { a: { outputs: { x: 500 } } },
      {
        processes: async () => {
          if (readings++ > 0) throw new Error("the process table does not read");
          return () => false;
        },
      },
    );
    expect((await boundRestingOutput(blind.port, LIMITS)).inUse).toBe(1);
    expect([...wrote.cleared, ...blind.cleared]).toEqual([]);
  });

  it("keeps a directory whose mark was gone when it was looked at again", async () => {
    let looks = 0;
    const { port, cleared } = host(
      { a: { outputs: { unmarked: 300, marked: 200 } } },
      {
        look: async () => ({
          usedAt: 0,
          marked: (looks++ === 0 ? ["unmarked", "marked"] : ["marked"]).map((path) => ({
            worktree: "a",
            path,
          })),
        }),
      },
    );
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 500,
      after: 300,
      cleared: 1,
      failed: 1,
    });
    expect(cleared).toEqual(["a/marked"]);
  });

  it("clears nothing when the process table does not read at all", async () => {
    const { port } = host(
      { a: { outputs: { x: 500 } } },
      { processes: () => Promise.reject(new Error("unreadable")) },
    );
    await expect(boundRestingOutput(port, LIMITS)).rejects.toThrow("unreadable");
  });

  it("goes past what does not read or go, and counts it", async () => {
    const { port, cleared } = host(
      {
        unreadable: { outputs: { x: 500 } },
        stuck: { usedAt: 1, outputs: { x: 200 } },
        goes: { usedAt: 2, outputs: { x: 150 } },
      },
      {
        measure: async ({ worktree }) => {
          if (worktree === "unreadable") throw new Error("gone");
          return worktree === "stuck" ? 200 : 150;
        },
      },
    );
    const clear = port.clear.bind(port);
    port.clear = async (output) => {
      if (output.worktree === "stuck") throw new Error("read-only");
      await clear(output);
    };
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 350,
      after: 200,
      cleared: 1,
      unread: 1,
      failed: 1,
    });
    expect(cleared).toEqual(["goes/x"]);
  });
});

describe("when a pass starts", () => {
  const MINUTE = 60 * 1000;
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Passes that each take a minute and end with the next of `outcomes`; `at` is when they began. */
  function passes(outcomes: (string | Error)[]) {
    const at: number[] = [];
    const reports: string[] = [];
    const start = () => {
      at.push(Date.now() / MINUTE);
      const outcome = outcomes.shift() ?? '{"restsAt":null}';
      return new Promise<string>((resolve, reject) => {
        setTimeout(
          () => (typeof outcome === "string" ? resolve(outcome) : reject(outcome)),
          MINUTE,
        );
      });
    };
    return { at, reports, passes: new RestingOutputPasses(start, (line) => reports.push(line)) };
  }

  it("starts none by itself, one when a session ended, and the next an hour later at the soonest", async () => {
    const { at, passes: made } = passes([]);
    await vi.advanceTimersByTimeAsync(600 * MINUTE);
    expect(at).toEqual([]);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    made.sessionEnded();
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(600 * MINUTE);
    expect(at).toEqual([600, 660]);
  });

  it("looks again for a session that ended while a pass ran", async () => {
    const { at, passes: made } = passes([]);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(MINUTE / 2);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(600 * MINUTE);
    expect(at).toEqual([0, 60]);
  });

  it("starts when a recent place can have rested, though no session ends", async () => {
    const { at, passes: made } = passes([
      JSON.stringify({ restsAt: 200 * MINUTE }),
      JSON.stringify({ restsAt: 210 * MINUTE }),
    ]);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(2_000 * MINUTE);
    expect(at).toEqual([0, 200, 260]);
  });

  it("starts for a session that ends before the time a recent place was waited for", async () => {
    const { at, passes: made } = passes([JSON.stringify({ restsAt: 300 * MINUTE })]);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(100 * MINUTE);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(2_000 * MINUTE);
    expect(at).toEqual([0, 100]);
  });

  it("keeps the earlier start when a pass gives a later time for a recent place", async () => {
    const { at, passes: made } = passes([JSON.stringify({ restsAt: 300 * MINUTE })]);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(MINUTE / 2);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(2_000 * MINUTE);
    expect(at).toEqual([0, 60]);
  });

  it("looks again an hour after a pass that failed or printed no JSON, until one answers", async () => {
    const waiting = JSON.stringify({ restsAt: 300 * MINUTE });
    const { at, reports, passes: made } = passes([waiting, new Error("exit_1"), "cut {", waiting]);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(100 * MINUTE);
    made.sessionEnded();
    await vi.advanceTimersByTimeAsync(2_000 * MINUTE);
    expect(at).toEqual([0, 100, 160, 220, 300]);
    expect(reports).toEqual([
      `resting_output ${waiting}`,
      "resting_output_failed exit_1",
      "resting_output cut {",
      `resting_output ${waiting}`,
      'resting_output {"restsAt":null}',
    ]);
  });
});
