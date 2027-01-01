import { describe, expect, it } from "vitest";

import {
  closeInnerWorktrees,
  type InnerWorktree,
  type InnerWorktreePort,
} from "../src/inner-worktrees.js";
import type { RestingOutputOutcome } from "../src/resting-output.js";
import { tidyRestingPlaces } from "../src/resting-places-pass.js";

const LIMITS = { restMs: 10, passMs: 100 };
const NOW = 1000;

interface Held {
  landed?: boolean;
  usedAt?: number;
  /** Why it stays. */
  stays?: string;
}

/** Worktrees by name, in the order the pass gets them. */
function host(held: Record<string, Held>, changes: Partial<InnerWorktreePort> = {}) {
  const removed: string[] = [];
  const port: InnerWorktreePort = {
    worktrees: async () => ({
      worktrees: Object.keys(held).map((worktree): InnerWorktree => ({
        repositoryRoot: "/repo",
        worktree,
        place: "/place",
        owner: { workspaceId: "wsp_1", projectId: "prj_1", branch: "lervo/one-abcdef" },
      })),
      unowned: 0,
      unread: 0,
    }),
    processes: async () => () => false,
    landed: async ({ worktree }) => held[worktree]!.landed ?? true,
    usedAt: async (worktree) => held[worktree]!.usedAt ?? 0,
    removal: async (worktree) => held[worktree]!.stays ?? { carry: [], commits: [] },
    remove: async ({ worktree }) => {
      removed.push(worktree);
      return null;
    },
    now: () => NOW,
    ...changes,
  };
  return { port, removed };
}

const NONE = {
  removed: 0,
  unlanded: 0,
  inUse: 0,
  recent: 0,
  kept: {},
  unowned: 0,
  unread: 0,
  waiting: 0,
  restsAt: null,
};

describe("closing the worktrees agents made inside their places (ADR-0964)", () => {
  it("closes what landed and rested, and counts why each other one stays", async () => {
    const { port, removed } = host(
      {
        done: {},
        unlanded: { landed: false },
        working: {},
        recent: { usedAt: NOW - 3 },
        earlier: { usedAt: NOW - 8 },
        dirty: { stays: "uncommitted_changes" },
        dirtyToo: { stays: "uncommitted_changes" },
        locked: { stays: "locked" },
      },
      { processes: async () => (worktree) => worktree === "working" },
    );
    expect(await closeInnerWorktrees(port, LIMITS)).toEqual({
      ...NONE,
      removed: 1,
      unlanded: 1,
      inUse: 1,
      recent: 2,
      kept: { uncommitted_changes: 2, locked: 1 },
      restsAt: NOW - 8 + LIMITS.restMs,
    });
    expect(removed).toEqual(["done"]);
  });

  it("takes a use ahead of the clock as now, so it is looked at again after one rest", async () => {
    const { port } = host({ a: { usedAt: NOW + 1_000_000 } });
    expect((await closeInnerWorktrees(port, LIMITS)).restsAt).toBe(NOW + LIMITS.restMs);
  });

  it("leaves one a process started to work in after the first reading", async () => {
    let readings = 0;
    const { port, removed } = host({ a: {} }, { processes: async () => () => ++readings > 1 });
    expect(await closeInnerWorktrees(port, LIMITS)).toEqual({ ...NONE, inUse: 1 });
    expect(removed).toEqual([]);
  });

  it("leaves and counts what does not read, and goes on with the next", async () => {
    const { port, removed } = host(
      { broken: {}, done: {} },
      {
        landed: async ({ worktree }) => {
          if (worktree === "broken") throw new Error("no such commit");
          return true;
        },
      },
    );
    expect(await closeInnerWorktrees(port, LIMITS)).toEqual({ ...NONE, removed: 1, unread: 1 });
    expect(removed).toEqual(["done"]);
  });

  it("counts by its reason one that Git or the record refused", async () => {
    const { port } = host({ a: {} }, { remove: async () => "not_removed" });
    expect(await closeInnerWorktrees(port, LIMITS)).toEqual({ ...NONE, kept: { not_removed: 1 } });
  });

  it("starts no other one once its time is over, and wants the next pass now", async () => {
    let now = NOW;
    const { port, removed } = host(
      { a: {}, b: {}, c: {} },
      { now: () => now, landed: async () => ((now += 60), true) },
    );
    expect(await closeInnerWorktrees(port, LIMITS)).toEqual({
      ...NONE,
      removed: 2,
      waiting: 1,
      restsAt: NOW + 120,
    });
    expect(removed).toEqual(["a", "b"]);
  });
});

describe("one pass over resting places", () => {
  const OUTPUT: RestingOutputOutcome = {
    before: 5,
    after: 5,
    cleared: 0,
    inUse: 0,
    recent: 0,
    unread: 0,
    unreadWorktrees: [],
    failed: 0,
    restsAt: null,
  };
  const { restsAt: _, ...worktrees } = NONE;

  it.each([
    [null, null, null],
    [7, null, 7],
    [null, 8, 8],
    [7, 8, 7],
    [9, 8, 8],
  ])("wants the next at the earlier of %s and %s", async (inner, output, expected) => {
    const order: string[] = [];
    const outcome = await tidyRestingPlaces({
      closeWorktrees: async () => (order.push("worktrees"), { ...NONE, restsAt: inner }),
      boundOutput: async () => (order.push("output"), { ...OUTPUT, restsAt: output }),
      now: () => NOW,
    });
    expect(outcome).toEqual({ ...OUTPUT, worktrees, restsAt: expected });
    expect(order).toEqual(["worktrees", "output"]);
  });

  it("bounds the output also when the worktrees could not be closed, says so, and wants another", async () => {
    const outcome = await tidyRestingPlaces({
      closeWorktrees: async () => {
        throw new Error("the process table does not read");
      },
      boundOutput: async () => OUTPUT,
      now: () => NOW,
    });
    expect(outcome).toEqual({ ...OUTPUT, worktrees: { failed: "command_failed" }, restsAt: NOW });
  });
});
