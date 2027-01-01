import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boundRestingOutput, type RestingOutputPort } from "../src/resting-output.js";
import { RestingOutputPasses } from "../src/resting-output-passes.js";

const LIMITS = { boundBytes: 100, restMs: 10 };
const NOW = 1000;

interface Held {
  /** When the worktree itself was last used. */
  usedAt?: number;
  /** When the output itself was last used, as its top shows, and as a look inside shows. */
  written?: number;
  inside?: number;
  kind?: "installed" | "built";
  /** Where links of the worktree lead. */
  leadsTo?: string[];
  outputs: Record<string, number>;
}

/** Worktrees by name, each with the bytes of its marked directories. */
function host(held: Record<string, Held>, changes: Partial<RestingOutputPort> = {}) {
  const cleared: string[] = [];
  const looked: string[] = [];
  const port: RestingOutputPort = {
    places: async () => ({
      places: Object.keys(held).map((worktree) => ({
        worktree,
        worktrees: [worktree],
        repositoryRoot: "/r",
        usedAt: 0,
      })),
      beside: [],
      unread: 0,
    }),
    processes: async () => () => false,
    look: async (_, worktree) => {
      const { usedAt = 0, written = 0, kind = "built", leadsTo = [], outputs } = held[worktree]!;
      const worktreeUse = { directory: worktree, at: usedAt };
      const found = Object.keys(outputs).map((path) => ({
        worktree,
        path,
        kind,
        uses: [
          kind === "installed" ? worktreeUse : { directory: `${worktree}/${path}`, at: written },
        ],
        worktreeUse,
      }));
      return { outputs: found, use: worktreeUse, leadsTo };
    },
    isGone: async () => false,
    lookAtLinks: async () => ({ use: { directory: "beside", at: 0 }, leadsTo: [] }),
    lookAgain: async (_, { uses }) => uses,
    contents: async ({ worktree, path }) => {
      looked.push(`${worktree}/${path}`);
      const { inside = 0, outputs } = held[worktree]!;
      return { bytes: outputs[path]!, changedAt: inside };
    },
    clear: async ({ worktree, path }) => {
      cleared.push(`${worktree}/${path}`);
    },
    now: () => NOW,
    ...changes,
  };
  return { port, cleared, looked };
}

/** One directory at rest, whose second look and later answers `second` gives. */
function changing(second: Partial<RestingOutputPort>) {
  const made = host({ a: { outputs: { x: 500 } } });
  const { contents, processes } = made.port;
  let judged = false;
  made.port.contents = async (output) => {
    if (judged) return (second.contents ?? contents)(output);
    judged = true;
    return contents(output);
  };
  made.port.processes = () => ((judged && second.processes) || processes)();
  if (second.lookAgain !== undefined) made.port.lookAgain = second.lookAgain;
  return made;
}

const NONE = {
  cleared: 0,
  inUse: 0,
  recent: 0,
  unread: 0,
  unreadWorktrees: [],
  failed: 0,
  restsAt: null,
};
const unreadable = () => Promise.reject(new Error("unreadable"));

describe("bounding what tools can make again in resting places (ADR-0888)", () => {
  it("clears nothing within the bound", async () => {
    const { port, cleared } = host({ a: { outputs: { x: 60 } }, b: { outputs: { x: 40 } } });
    expect(await boundRestingOutput(port, LIMITS)).toEqual({ ...NONE, before: 100, after: 100 });
    expect(cleared).toEqual([]);
  });

  it("clears the longest at rest first, the largest of those first, and stops at the bound", async () => {
    const { port, cleared } = host({
      newer: { written: 50, outputs: { x: 90 } },
      older: { inside: 20, outputs: { small: 5, large: 60, middle: 10 } },
    });
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 165,
      after: 95,
      cleared: 2,
    });
    expect(cleared).toEqual(["older/large", "older/middle"]);
  });

  it("clears output of a worktree somebody works in last, and the largest there first", async () => {
    const held = {
      working: { usedAt: 5, written: 1, outputs: { small: 60, large: 200, middle: 90 } },
      recent: { usedAt: NOW - 1, written: 2, outputs: { x: 80 } },
      resting: { written: 40, outputs: { x: 70 } },
    };
    const processes = async () => (directory: string) => directory === "working";
    const { port, cleared } = host(held, { processes });
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 500,
      after: 60,
      cleared: 4,
    });
    expect(cleared).toEqual(["resting/x", "working/large", "working/middle", "recent/x"]);
  });

  it("keeps what was installed in a worktree that is in use, and judges built output alone", async () => {
    const { port, cleared, looked } = host(
      {
        working: { kind: "installed", outputs: { x: 500 } },
        prepared: { kind: "installed", usedAt: NOW - 5, outputs: { x: 500 } },
        running: { outputs: { x: 500 } },
        written: { written: NOW - 4, outputs: { x: 500 } },
        deep: { inside: NOW - 3, outputs: { x: 500 } },
        // Files installed yesterday into a worktree at rest say nothing.
        idle: { kind: "installed", inside: NOW - 1, outputs: { x: 400 } },
      },
      { processes: async () => (directory) => ["working", "running/x"].includes(directory) },
    );
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 400,
      after: 0,
      cleared: 1,
      inUse: 2,
      recent: 3,
      restsAt: NOW - 5 + LIMITS.restMs,
    });
    expect(cleared).toEqual(["idle/x"]);
    // Only what may rest is walked through: twice for the one that went.
    expect(looked).toEqual(["deep/x", "idle/x", "idle/x"]);
  });

  it("takes the use of every worktree that links to what was installed for its use", async () => {
    const shared = (usedAt = 0) => ({ kind: "installed" as const, usedAt, outputs: { x: 500 } });
    const { port, cleared } = host(
      {
        "/recent": shared(),
        "/working": shared(),
        "/inside": shared(),
        "/around": shared(),
        "/idle": shared(1),
        "/xy": { kind: "installed", usedAt: 2, outputs: { xx: 500 } },
        "/built": { written: 1, outputs: { x: 500 } },
        "/a": { usedAt: NOW - 5, leadsTo: ["/recent/x", "/built/x"], outputs: {} },
        "/b": { leadsTo: ["/working/x"], outputs: {} },
        "/c": { usedAt: NOW - 1, leadsTo: ["/inside/x/bin", "/around", "/xy/x"], outputs: {} },
        "/d": { usedAt: 3, leadsTo: ["/idle/x"], outputs: {} },
      },
      { processes: async () => (directory) => directory === "/b" },
    );
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 1500,
      after: 0,
      cleared: 3,
      inUse: 1,
      recent: 3,
      restsAt: NOW - 5 + LIMITS.restMs,
    });
    expect(cleared).toEqual(["/built/x", "/xy/xx", "/idle/x"]);
  });

  it("asks the worktrees outside every place for their links too", async () => {
    const { port, cleared } = host(
      { "/a": { kind: "installed", outputs: { x: 500 } } },
      {
        lookAtLinks: async (worktree) => ({
          use: { directory: worktree, at: NOW - 1 },
          leadsTo: ["/a/x"],
        }),
      },
    );
    const { places } = port;
    port.places = async () => ({
      ...(await places()),
      beside: [{ worktree: "/own", repositoryRoot: "/r" }],
    });
    expect(await boundRestingOutput(port, LIMITS)).toMatchObject({ before: 0, recent: 1 });
    // Where its links lead is unknown then, and only what was built can go.
    port.lookAtLinks = unreadable;
    expect(await boundRestingOutput(port, LIMITS)).toMatchObject({ before: 0, unread: 2 });
    expect(cleared).toEqual([]);
  });

  it("keeps what was installed in a repository while one of its worktrees does not read", async () => {
    const { port, cleared } = host({
      installed: { kind: "installed", outputs: { x: 500 } },
      built: { outputs: { x: 400 } },
      unreadable: { outputs: {} },
    });
    const { look } = { ...port };
    port.look = async (place, worktree) =>
      worktree === "unreadable" ? unreadable() : look(place, worktree);
    const named = [{ worktree: "unreadable", reason: "unreadable" }];
    const held = { unread: 2, unreadWorktrees: named, cleared: 1 };
    expect(await boundRestingOutput(port, LIMITS)).toMatchObject(held);
    // Nobody can tell whether it still stands.
    port.isGone = unreadable;
    expect(await boundRestingOutput(port, LIMITS)).toMatchObject(held);
    expect(cleared).toEqual(["built/x", "built/x"]);
  });

  it("judges what was installed beside a worktree that was removed during the pass", async () => {
    const { port, cleared } = host(
      {
        removed: { outputs: {} },
        atRest: { kind: "installed", outputs: { x: 500 } },
        working: { kind: "installed", outputs: { x: 400 } },
      },
      {
        processes: async () => (directory) => directory === "working",
        isGone: async (worktree) => worktree === "removed",
      },
    );
    const { look } = { ...port };
    port.look = async (place, worktree) =>
      worktree === "removed" ? unreadable() : look(place, worktree);
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 500,
      after: 0,
      cleared: 1,
      inUse: 1,
    });
    expect(cleared).toEqual(["atRest/x"]);
  });

  it.each([
    ["the worktree's use", { kind: "installed" as const, usedAt: NOW - 8 }, NOW - 8],
    ["what was written at its top", { written: NOW - 8 }, NOW - 8],
    ["what changed deep in it", { inside: NOW - 8 }, NOW - 8],
    ["now, for a time ahead of the clock", { written: NOW + 1_000_000 }, NOW],
  ])("says when the first recent directory can have rested, by %s", async (_, use, usedAt) => {
    const { port } = host({
      later: { written: NOW + 5, outputs: { x: 1 } },
      a: { ...use, outputs: { x: 1 } },
    });
    expect((await boundRestingOutput(port, LIMITS)).restsAt).toBe(usedAt + LIMITS.restMs);
  });

  it("neither counts nor clears what may hold more than a tool can make again", async () => {
    const { port, cleared } = host({ a: { outputs: { x: 500 } } }, { contents: async () => null });
    expect(await boundRestingOutput(port, LIMITS)).toEqual({ ...NONE, before: 0, after: 0 });
    expect(cleared).toEqual([]);
  });

  it("stops at a directory a process started to use since", async () => {
    let readings = 0;
    const { port, cleared } = host(
      { a: { outputs: { x: 300, y: 200 } } },
      // The first reading finds the directories, the second precedes the first that goes.
      {
        processes: async () => {
          const reading = ++readings;
          return () => reading > 2;
        },
      },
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

  it.each([
    ["changed deep inside", { contents: async () => ({ bytes: 500, changedAt: 1 }) }, { inUse: 1 }],
    ["was used since", { lookAgain: async () => [{ directory: "a/x", at: 1 }] }, { inUse: 1 }],
    ["lost its mark", { lookAgain: async () => null }, { failed: 1 }],
    ["may hold more now", { contents: async () => null }, { failed: 1 }],
    ["is in a worktree that no longer reads", { lookAgain: unreadable }, { unread: 1 }],
    ["no longer reads itself", { contents: unreadable }, { unread: 1 }],
    ["cannot be told from one in use", { processes: unreadable }, { unread: 1 }],
  ])("keeps a directory that %s, and says so", async (_, second, count) => {
    const { port, cleared } = changing(second);
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      ...count,
      before: 500,
      after: "inUse" in count ? 0 : 500,
    });
    expect(cleared).toEqual([]);
  });

  it("clears nothing when the process table does not read at all", async () => {
    const { port } = host({ a: { outputs: { x: 500 } } }, { processes: unreadable });
    await expect(boundRestingOutput(port, LIMITS)).rejects.toThrow("unreadable");
  });

  it("goes past what does not read or go, and counts it", async () => {
    const { port, cleared } = host({
      unreadable: { outputs: { x: 500 } },
      stuck: { written: 1, outputs: { x: 200 } },
      goes: { written: 2, outputs: { x: 150 } },
    });
    const { look, clear } = { ...port };
    port.look = async (place, worktree) =>
      worktree === "unreadable" ? unreadable() : look(place, worktree);
    port.clear = async (output) => (output.worktree === "stuck" ? unreadable() : clear(output));
    expect(await boundRestingOutput(port, LIMITS)).toEqual({
      ...NONE,
      before: 350,
      after: 200,
      cleared: 1,
      unread: 1,
      unreadWorktrees: [{ worktree: "unreadable", reason: "unreadable" }],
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
