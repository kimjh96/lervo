import { describe, expect, it } from "vitest";

import {
  landsWhole,
  letGoOnRender,
  roomOnRender,
  roomUnheld,
} from "../src/features/conversation/view/end-room";
import { keptPlace } from "../src/features/conversation/view/kept-place";

// A reader whose chosen scroll stands in the list's range, from `top` to `bottom`.
const inRange = { chosen: -4000, now: -4000, top: -20000, bottom: 0 };

describe("keptPlace", () => {
  it("takes a change below a scrolling reader back in the room and writes no scroll", () => {
    expect(
      keptPlace({
        room: 900,
        base: 900,
        moved: -300,
        resting: false,
        scroll: inRange,
      }),
    ).toEqual({ step: "absorb", room: 600, to: null });
    expect(
      keptPlace({ room: 900, base: 900, moved: 250, resting: false, scroll: inRange }),
    ).toEqual({ step: "absorb", room: 1150, to: null });
  });

  it("takes every move below a scrolling reader in the room, past zero, and writes no scroll", () => {
    const scrolling = { base: 900, resting: false, scroll: inRange };
    expect(keptPlace({ ...scrolling, room: 200, moved: -500 })).toEqual({
      step: "absorb",
      room: -300,
      to: null,
    });
    // pli_39f42f88, real window c6: a later page of 100 items, 16,854 px, landed below a scrolling
    // reader over a room of 1,157 px. Written, the row moved by the 15,697 px the room lacked; drawn
    // past the list's end, the room takes the page whole until the reader rests.
    expect(keptPlace({ ...scrolling, base: 1350, room: 1157, moved: -16854 })).toEqual({
      step: "absorb",
      room: -15697,
      to: null,
    });
    expect(keptPlace({ ...scrolling, base: 1350, room: 0, moved: -300.25 })).toEqual({
      step: "absorb",
      room: -300.25,
      to: null,
    });
  });

  // Bora on #1687 at e06ed9c25: a window that holds the live end keeps no room at rest, and a row
  // that grew below the scrolling reader was written over their scroll, 68 px in the real window.
  // pli_bd3de1ae: taken only as far as the rows not mounted below the reader, a growth past them
  // was still written. Drawn past the list's end, the room has no such floor.
  it("takes growth below a scrolling reader below zero, however far, with no write", () => {
    const grown = { base: 0, moved: -68, resting: false, scroll: inRange };
    expect(keptPlace({ ...grown, room: 0 })).toEqual({ step: "absorb", room: -68, to: null });
    expect(keptPlace({ ...grown, room: -4980 })).toEqual({
      step: "absorb",
      room: -5048,
      to: null,
    });
  });

  it("takes moves while the reader scrolls in the reach the rows past the list's end add", () => {
    // The rows drawn 68 px past the end let the scroll stand up to 68 px past zero.
    const past = { chosen: 30, now: 30, top: -20000, bottom: 68 };
    expect(keptPlace({ room: -68, base: 0, moved: -12, resting: false, scroll: past })).toEqual({
      step: "absorb",
      room: -80,
      to: null,
    });
  });

  it("keeps the row with one write when the room's return at rest pulls the scroll back to zero", () => {
    // The reader rested 30 px past zero over a room 68 px below it. Its return took the rows drawn
    // past the end back, and the browser pulled the scroll to zero; the write counts from where
    // the reader was, so their row stays where they saw it.
    const returned = { chosen: 30, now: 0, top: -20000, bottom: 0 };
    expect(keptPlace({ room: 0, base: 0, moved: -68, resting: true, scroll: returned })).toEqual({
      step: "write",
      room: 0,
      to: -38,
    });
  });

  it("returns a room below zero at rest, then keeps the row with one write", () => {
    const rested = { base: 0, resting: true, scroll: inRange };
    expect(keptPlace({ ...rested, room: -68, moved: 0 })).toEqual({
      step: "return",
      room: 0,
      to: null,
    });
    expect(keptPlace({ ...rested, room: 0, moved: -68 })).toEqual({
      step: "write",
      room: 0,
      to: -4068,
    });
  });

  it("keeps the room under a window at the live end while the reader scrolls beyond a view of it", () => {
    // pli_39f42f88, layout check (2026-12-15): the later page that brought the window to the live
    // end landed below a reader 13,000 px above it, over a room of 12,005 px. Returned at once, it
    // left nothing for the page's rows that measured below the reader, and one wrote 32 px over
    // their scroll. While they scroll beyond a view of it, the room takes those changes; once they
    // rest, it returns, and the next keep writes the row's move while nothing scrolls.
    expect(
      keptPlace({
        room: 12005,
        base: 0,
        moved: -177.25,
        resting: false,
        scroll: inRange,
      }),
    ).toEqual({ step: "absorb", room: 11827.75, to: null });
    expect(
      keptPlace({
        room: 11827.75,
        base: 0,
        moved: -31.5,
        resting: false,
        scroll: inRange,
      }),
    ).toEqual({ step: "absorb", room: 11796.25, to: null });
    expect(
      keptPlace({ room: 11796.25, base: 0, moved: 0, resting: true, scroll: inRange }),
    ).toEqual({ step: "return", room: 0, to: null });
  });

  it("keeps the room under a window at the live end while the reader scrolls within a view of it", () => {
    // pli_570049f8: given back as the reader's scroll brought it within a view, the room's return
    // moved their row by all it gave back, and the next keep wrote that move over their scroll.
    // The room stays until they rest, as it does a view or more away.
    expect(
      keptPlace({
        room: 1318.5625,
        base: 0,
        moved: -140.5625,
        resting: false,
        scroll: inRange,
      }),
    ).toEqual({ step: "absorb", room: 1178, to: null });
    expect(keptPlace({ room: 1178, base: 0, moved: 0, resting: true, scroll: inRange })).toEqual({
      step: "return",
      room: 0,
      to: null,
    });
    // The room's return moves the row down by all it gave back, which one write takes back at rest.
    expect(keptPlace({ room: 0, base: 0, moved: 1178, resting: true, scroll: inRange })).toEqual({
      step: "write",
      room: 0,
      to: -2822,
    });
    // A row that shrinks below a scrolling reader under such a window fills the room, never a write.
    expect(keptPlace({ room: 0, base: 0, moved: 1178, resting: false, scroll: inRange })).toEqual({
      step: "absorb",
      room: 1178,
      to: null,
    });
    expect(
      keptPlace({ room: 0.5, base: 0, moved: -0.25, resting: false, scroll: inRange }),
    ).toEqual({ step: "absorb", room: 0.25, to: null });
  });

  it("returns the room to the let-go place first once the reader rests", () => {
    expect(keptPlace({ room: 600, base: 900, moved: -40, resting: true, scroll: inRange })).toEqual(
      { step: "return", room: 900, to: null },
    );
    expect(keptPlace({ room: 600, base: 0, moved: 0, resting: true, scroll: inRange })).toEqual({
      step: "return",
      room: 0,
      to: null,
    });
  });

  it("writes one scroll for the whole move once the room is the let-go place", () => {
    expect(
      keptPlace({ room: 900, base: 900, moved: -340, resting: true, scroll: inRange }),
    ).toEqual({ step: "write", room: 900, to: -4340 });
    expect(keptPlace({ room: 0, base: 0, moved: 0, resting: true, scroll: inRange })).toEqual({
      step: "write",
      room: 0,
      to: null,
    });
  });

  it("counts the write from the reader's scroll when the browser pulled it into a shrunk list", () => {
    // pli_39f42f88: the list shrank by 22,665.84 px below a reader at its start, the browser pulled
    // the scroll from -79,073 to -56,407, and a write counted from there moved the row 22,666 px.
    // The room takes what the list lost, and the write puts the scroll back where the reader was.
    const pulled = { chosen: -79073, now: -56407, top: -56406.84375, bottom: 0 };
    expect(
      keptPlace({
        room: 900,
        base: 900,
        moved: 22665.84375,
        resting: true,
        scroll: pulled,
      }),
    ).toEqual({ step: "write", room: 23565.84375, to: -79073 });
  });

  it("keeps a pulled reader's row at once, even while they scroll", () => {
    const pulled = { chosen: -30000, now: -20000, top: -20000, bottom: 0 };
    expect(
      keptPlace({ room: 900, base: 900, moved: 9000, resting: false, scroll: pulled }),
    ).toEqual({ step: "write", room: 9900, to: -30000 });
  });

  it("takes a page let go below a pulled reader in the room, in the write that keeps their row", () => {
    // pli_39f42f88, real window: a later page let go below a reader over 41,923 px of room moved
    // their row 16,885 px, and the browser pulled their scroll from -135,060 to -134,618.
    const pulled = { chosen: -135060, now: -134618, top: -134618, bottom: 0 };
    expect(
      keptPlace({
        room: 41923,
        base: 1126.5,
        moved: 16885,
        resting: false,
        scroll: pulled,
      }),
    ).toEqual({ step: "write", room: 58808, to: -135060 });
  });

  it("returns a spent room in the same write that keeps a pulled reader's row", () => {
    // Returned first, the room's return moved the row, the next commit read the pulled scroll as
    // the reader's, and the write fell short by the pull, 442 px in the real window (pli_39f42f88).
    const pulled = { chosen: -135060, now: -134618, top: -134618, bottom: 0 };
    expect(
      keptPlace({
        room: 100,
        base: 1126.5,
        moved: 500.25,
        resting: false,
        scroll: pulled,
      }),
    ).toEqual({ step: "write", room: 1126.25, to: -135586 });
  });

  it("keeps the place of the later pages a window let go, so they land into it again", () => {
    // pli_39f42f88, layout check under load (CI, 2026-12-14): two later pages let go below a reader
    // who read back moved their row 11,701.3 and 11,828.3 px, which the room took. Returned to the
    // window's room at rest, it had no place for them once they landed again below the reader as
    // they read down, and each was written over their scroll: 11,797 px.
    const up = keptPlace({
      room: 140.5625,
      base: 1350,
      moved: 11701.265625,
      resting: false,
      scroll: inRange,
    });
    expect(up).toEqual({ step: "absorb", room: 11841.828125, to: null });
    // At rest the room keeps that place.
    expect(
      keptPlace({
        room: 23670.078125,
        base: 1350,
        moved: 0,
        resting: true,
        scroll: inRange,
      }),
    ).toEqual({ step: "absorb", room: 23670.078125, to: null });
    // Read down, each page lands into it with no write, while the reader scrolls or rests.
    expect(
      keptPlace({
        room: 23670.078125,
        base: 1350,
        moved: -11796.75,
        resting: false,
        scroll: inRange,
      }),
    ).toEqual({ step: "absorb", room: 11873.328125, to: null });
    expect(
      keptPlace({
        room: 11873.328125,
        base: 1350,
        moved: -10000,
        resting: true,
        scroll: inRange,
      }),
    ).toEqual({ step: "absorb", room: 1873.328125, to: null });
  });

  it("keeps the part of a move under a pixel in the room, since the scroll moves in whole pixels", () => {
    // The row moved up 340.25 px; the write takes back 340, and a room 0.25 px smaller the rest.
    expect(
      keptPlace({
        room: 900,
        base: 900,
        moved: -340.25,
        resting: true,
        scroll: inRange,
      }),
    ).toEqual({ step: "write", room: 899.75, to: -4340 });
    // The next write folds that part in with its own move.
    expect(
      keptPlace({
        room: 899.75,
        base: 900,
        moved: -10.5,
        resting: true,
        scroll: inRange,
      }),
    ).toEqual({ step: "write", room: 900.25, to: -4011 });
    // A move that gives the room back its part is the room's to take.
    expect(
      keptPlace({
        room: 899.75,
        base: 900,
        moved: 0.25,
        resting: true,
        scroll: inRange,
      }),
    ).toEqual({ step: "absorb", room: 900, to: null });
  });

  it("leaves no room below zero at rest", () => {
    // A window at the live end keeps no room; a move under a pixel either way stays above zero.
    for (const moved of [-0.46875, 0.53125, -36.640625, 36.640625]) {
      const kept = keptPlace({
        room: 0,
        base: 0,
        moved,
        resting: true,
        scroll: inRange,
      });
      expect(kept.room).toBeGreaterThanOrEqual(0);
      expect(kept.room).toBeLessThan(1);
      expect((kept.to ?? inRange.now) + kept.room).toBe(inRange.now + moved);
    }
  });

  // The invariant the scroll fix rests on (pli_c3b12488): while the reader's hand moves and the
  // browser has not pulled their scroll, no room, let-go place, move, or place in the range makes
  // the view write a scroll; the room takes the whole move.
  it("never writes a scroll while the reader's hand moves and the scroll stands in its range", () => {
    const rooms = [-1200, -36.640625, -0.5, 0, 0.25, 1, 900, 11797];
    const bases = [0, 0.5, 900, 11797];
    const moves = [-22666, -300, -0.46875, 0, 0.53125, 2, 68, 1178];
    const scrolls = [
      inRange,
      { chosen: 0, now: 0, top: -20000, bottom: 0 },
      { chosen: -20000, now: -20000, top: -20000, bottom: 0 },
      { chosen: 296, now: 298, top: -9000, bottom: 1178 },
    ];
    let judged = 0;
    for (const room of rooms)
      for (const base of bases)
        for (const moved of moves)
          for (const scroll of scrolls) {
            expect(keptPlace({ room, base, moved, resting: false, scroll })).toEqual({
              step: "absorb",
              room: room + moved,
              to: null,
            });
            judged += 1;
          }
    expect(judged).toBe(rooms.length * bases.length * moves.length * scrolls.length);
  });

  it("writes under a moving hand only once the browser pulled the scroll out of its range", () => {
    const pulled = { chosen: -4000, now: -1200, top: -1200, bottom: 0 };
    const kept = keptPlace({ room: 0, base: 0, moved: 0, resting: false, scroll: pulled });
    expect(kept.step).toBe("write");
    expect(kept.to).toBe(-4000);
  });
});

// The hook's order for one commit of the list: the render that shows `now` changes the room by its
// items (`roomOnRender`); after the commit, the view keeps the row it holds (`keptPlace`), or, with
// no row held, decides the room alone (`roomUnheld`). Rows lay out from the list's end, so a row's
// place in the layout moves up by all that its distance from the end grows: the room under the rows
// and the heights of the rows below it.
describe("a later page the window lets go in the commit that unmounts the reader's row", () => {
  interface Row {
    readonly itemId: string;
    readonly height: number;
  }
  const rows = (prefix: string, count: number, height: number): Row[] =>
    Array.from({ length: count }, (_, at) => ({ itemId: `${prefix}${at}`, height }));
  const sizeOf = (row: Row) => row.height;
  const fromEnd = (room: number, shown: readonly Row[], reader: Row) =>
    room + shown.slice(shown.indexOf(reader) + 1).reduce((total, row) => total + sizeOf(row), 0);

  // pli_39f42f88, CI layout check at 9d5430c03: a fast drag up unmounted the held row in the commit
  // that let the later page go, the room returned to the window's room, and the page landed
  // 11,701 px over the reader's scroll as they read back down.
  it("keeps the page's place in the room, so the page lands again with no write", () => {
    const earlier = rows("e", 40, 300);
    const later = rows("l", 20, 585);
    const window = [...earlier, ...later];
    const reader = earlier[30];
    const dragged = { was: window, now: earlier, sizeOf, following: false };
    // The commit that lets the page go unmounts the held row: nothing measures a move.
    let room = roomOnRender({ room: 0, ...dragged });
    let letGo = letGoOnRender({ place: 0, ...dragged });
    room = roomUnheld({ room, base: letGo, resting: false });
    // The reader rests, and the first commit after the rest holds no row yet either.
    room = roomUnheld({ room, base: letGo, resting: true });
    expect(room).toBe(20 * 585);
    // The page lands again below the row the reader reads down to, while they scroll.
    const was = fromEnd(room, earlier, reader);
    const landing = { was: earlier, now: window, sizeOf, following: false };
    expect(landsWhole({ room, keeps: false, ...landing })).toBe(true);
    const landed = roomOnRender({ room, ...landing });
    letGo = letGoOnRender({ place: letGo, ...landing });
    const moved = was - fromEnd(landed, window, reader);
    const kept = keptPlace({
      room: landed,
      base: letGo,
      moved,
      resting: false,
      scroll: inRange,
    });
    expect(moved).toBe(0);
    expect(kept).toEqual({ step: "absorb", room: 0, to: null });
  });
});

describe("later pages a window let go from the live end, landing again as the reader reads down", () => {
  interface Row {
    readonly itemId: string;
    readonly height: number;
  }
  const rows = (prefix: string, count: number, height: number): Row[] =>
    Array.from({ length: count }, (_, at) => ({ itemId: `${prefix}${at}`, height }));
  const sizeOf = (row: Row) => row.height;
  const earlier = rows("e", 40, 300);
  const third = rows("c", 20, 590);
  const second = rows("b", 20, 585);
  const newest = rows("a", 6, 30);
  const windows = [
    [...earlier, ...third, ...second, ...newest],
    [...earlier, ...third, ...second],
    [...earlier, ...third],
    earlier,
  ];
  const reader = earlier[30];
  const fromEnd = (room: number, shown: readonly Row[]) =>
    room + shown.slice(shown.indexOf(reader) + 1).reduce((total, row) => total + sizeOf(row), 0);
  const last = { was: windows[1], now: windows[0], sizeOf, following: false };

  /**
   * Replays the commits from the live end, where the room is zero, up past three later pages and
   * back down to the last one, with a row below the reader growing by `grown` px while they scroll.
   * The room keeps the place of the pages let go (`letGoOnRender`). Returns the room and that place
   * as the last page comes.
   */
  const replay = (grown: number) => {
    let room = 0;
    let letGo = 0;
    const render = (was: readonly Row[], now: readonly Row[]) => {
      const change = { was, now, sizeOf, following: false };
      expect(landsWhole({ room, keeps: true, ...change })).toBe(true);
      room = roomOnRender({ room, ...change });
      letGo = letGoOnRender({ place: letGo, ...change });
    };
    for (let at = 1; at < windows.length; at += 1) render(windows[at - 1], windows[at]);
    const rested = { room, base: letGo, moved: 0, resting: true, scroll: inRange };
    expect(keptPlace(rested)).toEqual({ step: "absorb", room: letGo, to: null });
    for (let at = windows.length - 1; at > 1; at -= 1) render(windows[at], windows[at - 1]);
    // A row below the reader grows while they scroll, and the room takes it back.
    const absorbed = keptPlace({
      room,
      base: letGo,
      moved: -grown,
      resting: false,
      scroll: inRange,
    });
    expect(absorbed).toEqual({ step: "absorb", room: room - grown, to: null });
    return { room: absorbed.room, letGo };
  };

  it("lands the last page into its place while the reader scrolls and leaves no room", () => {
    const { room, letGo } = replay(0);
    expect(landsWhole({ room, keeps: false, ...last })).toBe(true);
    const landed = roomOnRender({ room, ...last });
    const place = letGoOnRender({ place: letGo, ...last });
    const moved = fromEnd(room, windows[1]) - fromEnd(landed, windows[0]);
    expect([landed, place, moved]).toEqual([0, 0, 0]);
    const kept = { room: landed, base: place, moved, scroll: inRange };
    expect(keptPlace({ ...kept, resting: false })).toEqual({ step: "absorb", room: 0, to: null });
    // They read on to the live end and rest there: no room is left to return, and nothing is
    // written over their scroll or at their rest (Bora on #1678 at 481955571).
    for (const resting of [false, true])
      expect(keptPlace({ room: 0, base: 0, moved: 0, resting, scroll: inRange }).to).toBeNull();
  });

  it("holds the last page until the reader rests when rows below them shrank, leaving room past its place", () => {
    const { room } = replay(-40);
    expect(landsWhole({ room, keeps: true, ...last })).toBe(true);
    expect(landsWhole({ room, keeps: false, ...last })).toBe(false);
    expect(roomOnRender({ room, ...last })).toBe(40);
  });

  // pli_39f42f88, layout check under load at 1dbc0da2c, 1 of 3 runs: a row below the reader grew
  // 31.5 px into the place of the last page, which landed that much taller than the room, 32 px
  // written over the reader's scroll. Bora on #1678 at 481955571: a room guessed besides that place,
  // 1,350 px, took the page whole, and the 1,318.5 px it did not spend stayed below the live end,
  // which only a write could take back, 1,318.5 px over the reader's scroll in 5 of 5 runs.
  it("holds the last page a grown row left the room short of until the reader rests, then writes once", () => {
    const { room, letGo } = replay(31.5);
    expect(landsWhole({ room, keeps: false, ...last })).toBe(false);
    const guessed = room + 1350;
    expect(landsWhole({ room: guessed, keeps: true, ...last })).toBe(true);
    expect(roomOnRender({ room: guessed, ...last })).toBe(1318.5);
    // The reader rests, and the page lands: the room holds nothing more, and one write keeps the
    // row while nothing scrolls.
    const landed = roomOnRender({ room, ...last });
    const place = letGoOnRender({ place: letGo, ...last });
    const moved = fromEnd(room, windows[1]) - fromEnd(landed, windows[0]);
    expect([landed, place, moved]).toEqual([0, 0, -31.5]);
    const kept = keptPlace({
      room: landed,
      base: place,
      moved,
      resting: true,
      scroll: inRange,
    });
    expect(kept).toEqual({ step: "write", room: 0.5, to: -4032 });
    // They read on to the live end: no room is left to return, and nothing is written.
    expect(
      keptPlace({ room: kept.room, base: 0, moved: 0, resting: false, scroll: inRange }).to,
    ).toBeNull();
  });
});
