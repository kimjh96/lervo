const BELOW = "data-below";

/** A mounted row's place in the virtualizer: its start and end, counted from the list's end. */
interface Placed {
  readonly start: number;
  readonly end: number;
}

/** The mark of the height of the rows not mounted below a row. */
export interface BelowMark {
  readonly [BELOW]: number;
}

/** Where the list shows the room under its rows, and what each row has below it to take more. */
interface RoomLayout<Row> {
  /** The list's end padding. */
  readonly padding: number;
  /**
   * Each row the list renders, counted from the list's end, with the gap drawn above it, which
   * stands for the rows not mounted between it and the row above, and its `BelowMark`.
   */
  readonly rows: readonly { readonly row: Row; readonly gap: number; readonly below: BelowMark }[];
}

/**
 * Lays out the room under the rows (`keptPlace`) in the list: the end padding, and the gaps that
 * stand for the rows not mounted between the rows it renders.
 *
 * The room is the virtualizer's start padding, so every row's start counts it. A room at zero or
 * more is the end padding. A room below zero is growth below a scrolling reader that the view took
 * instead of writing their scroll, and the list shows it by drawing the rows not mounted below them
 * shorter. Padding cannot go below zero: in the column-reverse scroller its scroll's origin is the
 * list's end, so a negative end margin pushed rows into overflow the reader could not reach (CSS
 * Overflow 3; Bora on #1687). So the part of the room below zero comes out of the end padding's
 * unmounted rows first, then out of the gaps from the list's end up, and the rows above the gap
 * that took the last of it stand where the virtualizer places them.
 *
 * The row that grows below a scrolling reader is mounted, since a changed item mounts to be laid
 * out (`rowsAhead`): the newest row of a streaming reply stands at the list's end with nothing
 * unmounted below it. The rows not mounted between it and the reader's rows are gaps, so each row
 * marks all it has below it, the end padding's unmounted rows and every gap under it, and the view
 * takes the room below zero only as far as the row it keeps can show (`useKeptPlace`): counted
 * from the end padding alone, a growing newest row left nothing to take, and the view wrote over
 * the reader's moving scroll (Bora on #1687, eea7b8912).
 */
export function roomLayout<Row extends Placed>(
  rows: readonly Row[],
  room: number,
): RoomLayout<Row> {
  const first = rows[0];
  if (first === undefined) return { padding: 0, rows: [] };
  let owed = Math.max(0, -first.start);
  let below = first.start - room;
  const laid = rows.map((row, at) => {
    const mark = { [BELOW]: below };
    const above = rows[at + 1];
    if (above === undefined) return { row, gap: 0, below: mark };
    const unmounted = above.start - row.end;
    const taken = Math.min(unmounted, owed);
    owed -= taken;
    below += unmounted;
    return { row, gap: unmounted - taken, below: mark };
  });
  return { padding: Math.max(0, first.start), rows: laid };
}

/** The height of the rows not mounted below `row`, as the list marked it (`roomLayout`). */
export const belowOf = (row: Element) => Number(row.getAttribute(BELOW) ?? 0);
