import { useEffect, useState } from "react";

import { motion } from "../design/generated/motion";

/**
 * The rows that moved to another place: keys new in `next` whose item `previous` already listed
 * under another key, such as a conversation that was pinned.
 */
export function movedOf<T>(
  previous: readonly T[],
  next: readonly T[],
  keyOf: (item: T) => string,
  idOf: (item: T) => string,
): ReadonlySet<string> {
  const keys = new Set(previous.map(keyOf));
  const ids = new Set(previous.map(idOf));
  return new Set(next.filter((item) => !keys.has(keyOf(item)) && ids.has(idOf(item))).map(keyOf));
}

/**
 * The rows that moved while the person watched, for `motion.duration.enter`. A list gives a row
 * that changes its place a key of that place, so the row leaves where it was, through
 * `useDepartingInPlace`, and arrives at its new place with its space (ADE motion, "Moving a row"):
 * the rows around it slide, and none jumps.
 */
export function useMoved<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  idOf: (item: T) => string,
): ReadonlySet<string> {
  const signature = items.map(keyOf).join("\n");
  const [seen, setSeen] = useState({ signature, items });
  const [moved, setMoved] = useState<ReadonlySet<string>>(() => new Set());
  if (seen.signature !== signature) {
    setSeen({ signature, items });
    setMoved(movedOf(seen.items, items, keyOf, idOf));
  }
  useEffect(() => {
    if (moved.size === 0) return;
    const timer = setTimeout(() => setMoved(new Set()), motion.enterMs);
    return () => clearTimeout(timer);
  }, [moved]);
  return moved;
}

/** A row's place, such as pinned or listed, and how often it moved to another index. */
export type PlaceRows = ReadonlyMap<string, { readonly place: string; readonly moves: number }>;

/**
 * The rows of `items` after `previous`: a row whose place changed while it moved to another index
 * counts a move, and one that changed its place at the same index does not. A row that just left
 * keeps its count, so it leaves under the key it was shown with.
 */
export function nextPlaceRows<T>(
  previous: { readonly items: readonly T[]; readonly rows: PlaceRows },
  items: readonly T[],
  placeOf: (item: T) => string,
  idOf: (item: T) => string,
): PlaceRows {
  const before = previous.items.map(idOf);
  const present = new Set(items.map(idOf));
  return new Map([
    ...[...previous.rows].filter(([id]) => !present.has(id) && before.includes(id)),
    ...items.map((item, index): [string, { place: string; moves: number }] => {
      const id = idOf(item);
      const place = placeOf(item);
      const known = previous.rows.get(id);
      const moved = known !== undefined && known.place !== place && before.indexOf(id) !== index;
      return [id, { place, moves: (known?.moves ?? 0) + (moved ? 1 : 0) }];
    }),
  ]);
}

/**
 * Keys that change only when a row changes its place, for `useMoved` and `useDepartingInPlace`:
 * a row whose place, such as pinned or listed, changes while it stays at the same index keeps its
 * key, so pinning the top row only adds its sign and moves nothing (2026-11-29).
 */
export function usePlaceKeys<T>(
  items: readonly T[],
  placeOf: (item: T) => string,
  idOf: (item: T) => string,
): (item: T) => string {
  const [state, setState] = useState(() => ({
    items,
    rows: nextPlaceRows({ items: [], rows: new Map() }, items, placeOf, idOf),
  }));
  let rows = state.rows;
  if (state.items !== items) {
    rows = nextPlaceRows(state, items, placeOf, idOf);
    setState({ items, rows });
  }
  return (item) => `${idOf(item)}:${rows.get(idOf(item))?.moves ?? 0}`;
}
