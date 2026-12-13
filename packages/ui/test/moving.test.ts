import { describe, expect, it } from "vitest";

import { departedOf } from "../src/motion/departing";
import { movedOf, nextPlaceRows, placeKeyOf } from "../src/motion/moving";

describe("rows that move", () => {
  const key = (item: { id: string; place: string }) => `${item.place}:${item.id}`;
  const id = (item: { id: string }) => item.id;

  it("names a row that changed its place, never one that arrived or stayed", () => {
    const before = [
      { id: "a", place: "listed" },
      { id: "b", place: "listed" },
    ];
    const after = [
      { id: "b", place: "pinned" },
      { id: "a", place: "listed" },
      { id: "c", place: "listed" },
    ];
    expect([...movedOf(before, after, key, id)]).toEqual(["pinned:b"]);
    expect(movedOf(after, after, key, id).size).toBe(0);
  });
});

describe("a row's key across pinning (2026-11-29)", () => {
  const place = (row: { id: string; pinned: boolean }) => (row.pinned ? "pinned" : "listed");
  const id = (row: { id: string }) => row.id;
  const start = (items: { id: string; pinned: boolean }[]) => ({
    items,
    rows: nextPlaceRows({ items: [], rows: new Map() }, items, place, id),
  });

  it("keeps the key of a row pinned where it already was, so it does not move", () => {
    const before = start([
      { id: "a", pinned: false },
      { id: "b", pinned: false },
    ]);
    const after = [
      { id: "a", pinned: true },
      { id: "b", pinned: false },
    ];
    expect(nextPlaceRows(before, after, place, id).get("a")).toEqual({ place: "pinned", moves: 0 });
  });

  it("counts a move for a row pinned from below, and keeps a row that just left", () => {
    const before = start([
      { id: "a", pinned: false },
      { id: "b", pinned: false },
    ]);
    const after = [{ id: "b", pinned: true }];
    const rows = nextPlaceRows(before, after, place, id);
    expect(rows.get("b")).toEqual({ place: "pinned", moves: 1 });
    expect(rows.get("a")).toEqual({ place: "listed", moves: 0 });
  });
});

describe("a moved row under both of its keys", () => {
  type Row = { id: string; pinned: boolean };
  const place = (row: Row) => (row.pinned ? "pinned" : "listed");
  const id = (row: Row) => row.id;

  it("leaves under the key it was shown with and arrives under a new one", () => {
    const a = { id: "a", pinned: false };
    const b = { id: "b", pinned: false };
    const before = [a, b];
    const shownAs = new WeakMap<Row, string>();
    const start = nextPlaceRows({ items: [], rows: new Map() }, before, place, id);
    for (const row of before) shownAs.set(row, placeKeyOf(start, shownAs, id)(row));

    const pinned = { id: "b", pinned: true };
    const after = [pinned, a];
    const keyOf = placeKeyOf(
      nextPlaceRows({ items: before, rows: start }, after, place, id),
      shownAs,
      id,
    );

    expect(keyOf(b)).toBe("b:0");
    expect(keyOf(pinned)).toBe("b:1");
    expect([...movedOf(before, after, keyOf, id)]).toEqual(["b:1"]);
    expect(departedOf(before, after, [], keyOf)).toEqual([b]);
  });
});
