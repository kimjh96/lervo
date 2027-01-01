import { describe, expect, it, vi } from "vitest";

import { JumpShowings } from "../src/features/conversation/model/jump-shown";
import { type ViewFrame, ViewMoves } from "../src/features/conversation/model/view-moves";
import { shellViewMoves } from "../src/platform/view-moves";
import type { ViewMove } from "../src/ports";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

/** A frame of a view reading far above the end, in which nothing moved. */
const still: ViewFrame = {
  atMs: 0,
  clockMs: 0,
  gapMs: 16,
  shift: 0,
  topBefore: 5000,
  top: 5000,
  written: 0,
  endBefore: 9000,
  end: 9000,
  live: false,
  rowsBefore: 0,
  rowsAfter: 0,
  listChange: 0,
  viewChange: 0,
  input: "wheel",
  inputAgoMs: 4,
  openForMs: 60_000,
};

/** The moves that `frames` end up as, once the view has been still. */
function movesOf(...frames: Partial<ViewFrame>[]): ViewMove[] {
  const moves = new ViewMoves();
  const ended = frames.map((frame) => moves.take({ ...still, ...frame }));
  return [...ended, moves.end()].filter((move) => move !== null);
}

/** The view at its live end, where an arrival makes the list `by` longer and the view follows. */
const followed = (by: number): Partial<ViewFrame> => ({
  live: true,
  topBefore: 9000,
  top: 9000 + by,
  end: 9000 + by,
  written: by,
  shift: -by,
  listChange: by,
});

describe("the conversation view's moves no reader made", () => {
  it("counts no scroll of the reader, however far", () => {
    expect(movesOf({ top: 4200, shift: 800 }, { top: 4990, shift: 10.4 })).toEqual([]);
  });

  it("counts no earlier page that lands with the reader's place kept, also in a scroll", () => {
    const landed = { end: 12_000, listChange: 3000, rowsBefore: 40, written: 3000 };
    expect(movesOf({ ...landed, top: 8000 }, { ...landed, top: 7900, shift: 100 })).toEqual([]);
  });

  it("counts what the list moved past the reader's scroll, with what came before it", () => {
    const [move, ...others] = movesOf(
      { atMs: 1000, rowsBefore: 40, listChange: 3000, end: 12_000, top: 8000, written: 3000 },
      // The reader scrolled 60 px up, and the list moved the rows 38 px more.
      { atMs: 1100, top: 4902, written: -38, shift: 98 },
      { atMs: 1400 },
    );
    expect(others).toEqual([]);
    expect(move).toMatchObject({
      frames: 1,
      moved: 38,
      largest: 38,
      read: -60,
      rowsBefore: 40,
      listChange: 3000,
      live: false,
      input: "wheel",
    });
  });

  it("counts a move that rows above the reader made with no scroll at all", () => {
    expect(movesOf({ shift: 22, end: 9022, listChange: 22 })[0]).toMatchObject({ largest: 22 });
  });

  it("follows a line at the live end, and counts a longer step or one that goes back", () => {
    expect(movesOf(followed(24))).toEqual([]);
    expect(movesOf(followed(66))[0]).toMatchObject({ largest: -66, live: true });
    expect(movesOf(followed(-12))[0]).toMatchObject({ largest: 12, live: true });
  });

  it("counts the browser pulling the view back from a list that got shorter", () => {
    const pulled = { topBefore: 9000, top: 8700, end: 8700, shift: 300, listChange: -300 };
    expect(movesOf({ ...pulled, live: true })[0]).toMatchObject({ largest: 300, read: 0 });
  });

  it("joins the frames of one move and parts moves that lie apart", () => {
    const moves = movesOf(
      { atMs: 0, shift: 40, gapMs: 16 },
      { atMs: 50, shift: -40, gapMs: 50 },
      { atMs: 66 },
      { atMs: 384, gapMs: 318 },
      { atMs: 400, shift: 5 },
    );
    expect(moves).toHaveLength(2);
    expect(moves[0]).toMatchObject({ frames: 2, moved: 0, largest: 40, spanMs: 50, gapMs: 50 });
    expect(moves[1]).toMatchObject({ frames: 1, moved: 5 });
  });

  it.each([
    ["the next frame", { atMs: 666, shift: -40, gapMs: 666 }],
    ["the next frame, past the longest move", { atMs: 1400, shift: -40, gapMs: 1400 }],
    ["a frame after one that stood", { atMs: 16 }, { atMs: 300, shift: -40, gapMs: 284 }],
    ["a frame its own scripts held", { atMs: 16 }, { atMs: 316, shift: -40, gapMs: 16 }],
    ["a frame after a late one that stood", { atMs: 300, gapMs: 300 }, { atMs: 316, shift: -40 }],
  ])("keeps a move whole when a late frame parts it: %s", (_, ...later) => {
    const moves = movesOf({ atMs: 0, shift: 40 }, ...later);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ frames: 2, moved: 0, largest: 40 });
  });

  it("joins what follows a stop of frames, as in a hidden window, and tells the stop by its gap", () => {
    // No frame shows whether the view stood while the window was hidden, so both are one move.
    const moves = movesOf(
      { atMs: 0, shift: 40 },
      { atMs: 100, gapMs: 100 },
      { atMs: 60_100, shift: 22, gapMs: 60_000 },
      { atMs: 60_116, shift: 5 },
    );
    expect(moves).toHaveLength(2);
    expect(moves[0]).toMatchObject({ frames: 2, moved: 62, spanMs: 60_100, gapMs: 60_000 });
    expect(moves[1]).toMatchObject({ frames: 1, moved: 5 });
  });

  it("counts a wait before the first frame in the gap, which joined nothing", () => {
    const [move] = movesOf({ atMs: 60_000, shift: 40, gapMs: 60_000 }, { atMs: 60_016, shift: 5 });
    expect(move).toMatchObject({ frames: 2, moved: 45, spanMs: 16, gapMs: 60_000 });
  });

  it("ends a move once the view was seen standing, or the move grew too long", () => {
    const stood = [{ atMs: 16 }, { atMs: 160, gapMs: 144 }, { atMs: 176 }];
    expect(movesOf({ shift: 40 }, ...stood, { atMs: 192, shift: -40 })).toHaveLength(2);
    const long = Array.from({ length: 80 }, (_, index) => ({ atMs: index * 16, shift: 5 }));
    expect(movesOf(...long).map(({ frames }) => frames)).toEqual([64, 16]);
  });

  it("records a move under the time of day it began, whatever the page's clock says", () => {
    const slept = { atMs: 2000, clockMs: 1_798_000_000_000 };
    expect(
      movesOf({ ...slept, shift: 40 }, { atMs: 2050, clockMs: 1_798_003_600_000, shift: 9 })[0],
    ).toMatchObject({ atMs: 1_798_000_000_000, spanMs: 50 });
  });

  it("says how many frames it could not judge", () => {
    expect(movesOf({ shift: null }, { shift: null }, { shift: 9 })[0]?.unreadFrames).toBe(2);
  });
});

describe("the shell's log of moves", () => {
  it("writes a run of moves in one call and reports those it could not keep", async () => {
    vi.useFakeTimers();
    const [move] = movesOf({ shift: 9 });
    if (move === undefined) throw new Error("The frame made no move.");
    const log = shellViewMoves();
    invoke.mockRejectedValueOnce("view_moves_unwritten").mockResolvedValue(undefined);
    for (let count = 0; count < 70; count += 1) log.record(move);
    await vi.advanceTimersByTimeAsync(1000);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({ dropped: 6, moves: { length: 64 } });
    log.record(move);
    await vi.advanceTimersByTimeAsync(1000);
    expect(invoke.mock.calls[1]).toEqual([
      "record_view_moves",
      { moves: [move], jumps: [], dropped: 70 },
    ]);
    vi.useRealTimers();
  });

  it("brings the times the jump showed in the same call, under the same bound", async () => {
    vi.useFakeTimers();
    invoke.mockReset().mockResolvedValue(undefined);
    const [move] = movesOf({ shift: 9 });
    if (move === undefined) throw new Error("The frame made no move.");
    const jumps = new JumpShowings();
    jumps.take(still, { shown: true, atEnd: true, left: null });
    const shown = jumps.end(100);
    if (shown === null) throw new Error("The jump did not show.");
    const log = shellViewMoves();
    for (let count = 0; count < 63; count += 1) log.record(move);
    log.jumpShown(shown);
    log.jumpShown(shown);
    await vi.advanceTimersByTimeAsync(1000);
    expect(invoke.mock.calls).toMatchObject([
      ["record_view_moves", { moves: { length: 63 }, jumps: [shown], dropped: 1 }],
    ]);
    vi.useRealTimers();
  });
});
