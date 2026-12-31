import { beforeEach, describe, expect, it, vi } from "vitest";

import { type LineCame, LateLines } from "../src/features/conversation/model/late-lines";
import { WaitingLines } from "../src/features/conversation/model/waiting-lines";
import { shellLateLines } from "../src/platform/late-lines";
import type { LateLine } from "../src/ports";

const invoke = vi.hoisted(() => vi.fn<(command: string, brought: unknown) => Promise<void>>());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

/** Lines are made at 500 on the time of day, which stands 1000 ahead of the page's clock. */
const came = (row: string): LineCame => ({
  madeAtMs: row === "untold" ? null : 500,
  arrived: !row.startsWith("page"),
  own: row === "mine",
});

/** An open list of a, b, c, and d, and what is recorded of each change of it. */
function opened() {
  const waiting = new WaitingLines();
  const lines = new LateLines();
  const at = (now: number) => ({ now, clockMs: 1000 + now });
  const take = (now: number, ...rows: string[]) => {
    waiting.admit(rows);
    return lines.take(waiting.steps(), came, at(now));
  };
  take(0, "a", "b", "c", "d");
  return { waiting, lines, at, take };
}

describe("the record of late lines", () => {
  it("counts no line the conversation opened with", () => {
    const { lines, at } = opened();
    expect(lines.end(at(1))).toEqual({ late: [], counted: null });
  });

  it("counts a line after the last, and records none", () => {
    const { lines, at, take } = opened();
    expect(take(1, "a", "b", "c", "d", "e", "page1").late).toEqual([]);
    expect(lines.end(at(2)).counted).toEqual({ atMs: 1002, arrived: 1, read: 1 });
  });

  it("tells where a line that went in at once had its place", () => {
    const { waiting, take } = opened();
    const ways = (now: number, ...rows: string[]) =>
      take(now, ...rows).late.map(({ went }) => went);
    expect(ways(1, "a", "at-end", "b", "c", "d")).toEqual(["end"]);
    waiting.stands(new Set(["c"]));
    expect(ways(2, "a", "over", "at-end", "b", "c", "d")).toEqual(["above"]);
    expect(ways(3, "a", "over", "at-end", "b", "c", "under", "d")).toEqual(["below"]);
    waiting.stands(new Set());
    expect(ways(4, "a", "over", "at-end", "b", "c", "under", "untold", "d")).toEqual(["unseen"]);
  });

  it("records a line that waited once it goes in, with when it came and how long it waited", () => {
    const { waiting, take } = opened();
    waiting.stands(new Set(["b", "c"]));
    expect(take(100, "a", "b", "mine", "c", "d").late).toEqual([]);
    expect(take(200, "a", "b", "mine", "c", "d").late).toEqual([]);
    waiting.stands("end");
    expect(take(900, "a", "b", "mine", "c", "d").late).toEqual([
      { atMs: 1100, lateMs: 600, arrived: true, own: true, waitedMs: 800, went: "end" },
    ]);
  });

  it("tells a jump from a reader who scrolled to the end", () => {
    const { waiting, take } = opened();
    waiting.stands(new Set(["b"]));
    take(1, "a", "page1", "b", "c", "d");
    waiting.letIn(true);
    expect(take(2, "a", "page1", "b", "c", "d").late).toMatchObject([
      { arrived: false, went: "jump" },
    ]);
  });

  it("records a line that still waits as gone, when the list is read anew and at the close", () => {
    const { waiting, lines, at, take } = opened();
    waiting.stands(new Set(["b"]));
    take(1, "a", "untold", "b", "c", "d");
    expect(take(5, "a", "b", "c", "d").late).toMatchObject([
      { lateMs: null, waitedMs: 4, went: "gone" },
    ]);
    take(6, "a", "x", "b", "c", "d");
    expect(lines.end(at(8))).toMatchObject({
      late: [{ waitedMs: 2, went: "gone" }],
      counted: { arrived: 2, read: 0 },
    });
  });

  it("records a line that waited as parted when a row beside it leaves the list", () => {
    // The row before it, the row after it, every row after it, and every row before it.
    for (const left of [["b"], ["c"], ["c", "d"], ["a", "b"]]) {
      const { waiting, lines, at, take } = opened();
      waiting.stands(new Set(["b", "c"]));
      take(1, "a", "b", "x", "c", "d");
      const rows = ["a", "b", "x", "c", "d"].filter((row) => !left.includes(row));
      expect(take(5, ...rows).late).toMatchObject([{ waitedMs: 4, went: "parted" }]);
      expect(lines.end(at(9)).late).toEqual([]);
    }
  });

  it("counts anew after each hundred lines", () => {
    const { lines, at, take } = opened();
    const more = Array.from({ length: 100 }, (_, index) => `n${String(index)}`);
    const rows = ["a", "b", "c", "d", ...more];
    expect(take(1, ...rows).counted).toEqual({ atMs: 1001, arrived: 100, read: 0 });
    take(2, ...rows, "z");
    expect(lines.end(at(3)).counted?.arrived).toBe(1);
  });
});

describe("the shell's log of late lines", () => {
  beforeEach(() => {
    invoke.mockReset().mockResolvedValue(undefined);
  });
  const late = (atMs: number): LateLine => ({
    atMs,
    lateMs: 1,
    arrived: true,
    own: false,
    waitedMs: 0,
    went: "end",
  });

  it("brings the next call what one that failed did not write", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    invoke.mockRejectedValueOnce("late_lines_unwritten");
    const log = shellLateLines();
    log.record([late(1)], { atMs: 1, arrived: 3, read: 1 });
    await Promise.resolve();
    expect(warned).toHaveBeenCalledWith("record_late_lines", "late_lines_unwritten");
    warned.mockRestore();
    log.record([late(2)], { atMs: 2, arrived: 4, read: 0 });
    expect(invoke.mock.lastCall).toEqual([
      "record_late_lines",
      { late: [late(2)], counted: { atMs: 2, arrived: 7, read: 1 }, dropped: 1 },
    ]);
    log.record([], null);
    expect(invoke.mock.lastCall?.[1]).toEqual({ late: [], counted: null, dropped: 0 });
  });

  it("counts the late lines past the most one call may bring", () => {
    shellLateLines().record(
      Array.from({ length: 70 }, (_, at) => late(at)),
      null,
    );
    expect(invoke.mock.lastCall?.[1]).toMatchObject({ late: { length: 64 }, dropped: 6 });
  });
});
